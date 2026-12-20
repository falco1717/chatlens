// Questions Claude Code asks you during a ChatLens reply: a tool that needs your
// OK, AskUserQuestion, and plan approval (ExitPlanMode). Shared by ChatLens on
// the PC (lib/pcrun.mjs) and the sync agent (sync/chatlens-sync.mjs).
//
// The CLI runs with `--permission-prompt-tool stdio --input-format stream-json`:
// when something needs your OK it prints a `control_request` (subtype can_use_tool)
// and waits for a `control_response` on its stdin. Each request becomes a stream
// line for the page (chatlens_permission_request); your answer comes back through
// answerPrompt() and is written to that CLI's stdin.
import crypto from 'node:crypto';

export const PROMPT_TIMEOUT_MS = Number(process.env.CHATLENS_PROMPT_TIMEOUT_MS) || 15 * 60e3;

// What kind of card the page shows.
export const promptKind = (tool) => (tool === 'AskUserQuestion' ? 'question' : tool === 'ExitPlanMode' ? 'plan' : 'permission');

// Bypass permissions: every tool runs without a card, but Claude can still ask you a question or show
// you a plan (as in the desktop app). Claude Code says which mode it is in; see lib/livecli.mjs.
export const isBypass = (job) => !!(job.fullTools || job.permission === 'bypassPermissions');
// Read only (a chat with no mode set): tools beyond reading are refused without a card; questions and plans still ask.
// Manual (default) asks with a card; Don't ask (dontAsk) never asks, Claude Code refuses by itself.
export const isReadOnly = (job) => !['acceptEdits', 'plan', 'auto', 'default', 'dontAsk'].includes(job.permission);

/** Extra CLI arguments so a turn can ask you things (questions and plans in every mode). */
export function promptArgs(job) {
  const a = ['--permission-prompt-tool', 'stdio'];
  // so "Accept and bypass permissions" on a plan can switch to it
  if (job.permission === 'plan') a.push('--allow-dangerously-skip-permissions');
  return a;
}

// "Always allow" rules ChatLens keeps for a chat (the ones Claude Code itself only keeps for one session).
export const ruleText = (r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName);
export function sessionRules(suggestions) {
  const out = [];
  for (const s of suggestions || []) if (s?.type === 'addRules' && s.behavior === 'allow' && s.destination === 'session') for (const r of s.rules || []) if (r?.toolName) out.push(ruleText(r));
  return out;
}

// The desktop app's wording for a denial with a note (and for asking to revise a plan).
const NOTE_PREFIX = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n";
const DISMISSED = '[User dismissed — do not proceed, wait for next instruction]';
// A short form of what was asked, for "User rejected <tool> <this>."
function summary(i) {
  const s = i.command || i.file_path || i.notebook_path || i.url || i.query || i.pattern || '';
  return typeof s === 'string' ? s.slice(0, 300) : '';
}

/**
 * Your answer from the page, in the form Claude Code expects (a PermissionResult).
 *  permission: {allow, always?, mode?} or {allow: false, message?}   (message = the note from "Add note")
 *  question:   {answers: {"<question text>": "label" | ["label", ...] | "typed text"}}  ({allow:false} = dismissed)
 *  plan:       {allow: true, mode: 'acceptEdits'|'auto'|'bypassPermissions'|'default'} or {allow: false, message?}
 */
export function cliAnswer(req, d = {}) {
  const input = req.input && typeof req.input === 'object' ? req.input : {};
  if (req.kind === 'question') {
    // Claude reads multi-select answers as one comma-separated string.
    const answers = {};
    if (d.answers && typeof d.answers === 'object') for (const [q, a] of Object.entries(d.answers)) answers[String(q)] = Array.isArray(a) ? a.map(String).join(', ') : String(a ?? '');
    else for (const q of Array.isArray(input.questions) ? input.questions : []) answers[String(q.question)] = DISMISSED;
    return { behavior: 'allow', updatedInput: { ...input, answers } };
  }
  if (d.allow === true) {
    const r = { behavior: 'allow', updatedInput: input };
    const ups = [];
    // "Always allow": Claude Code's own suggested rules, echoed back (it saves them where they say).
    if (d.always === true && req.kind === 'permission' && req.suggestions?.length) ups.push(...req.suggestions);
    // Accepting a plan (or "Allow and switch to Auto") changes the session's mode, as in the desktop app.
    if (['acceptEdits', 'auto', 'bypassPermissions', 'default'].includes(d.mode) && (req.kind === 'plan' || d.mode === 'auto')) ups.push({ type: 'setMode', mode: d.mode, destination: 'session' });
    if (ups.length) r.updatedPermissions = ups;
    return r;
  }
  const note = typeof d.message === 'string' && d.message.trim() ? d.message.trim() : '';
  if (note) return { behavior: 'deny', message: NOTE_PREFIX + note, interrupt: false };
  if (req.kind === 'plan') return { behavior: 'deny', message: 'User rejected the plan. Please acknowledge this and suggest alternative approaches.', interrupt: false };
  const what = summary(input);
  return { behavior: 'deny', message: `User rejected ${req.tool}${what ? ' ' + what : ''}. Please acknowledge this and suggest alternative approaches.`, interrupt: false };
}

const jobs = new Map(); // job id -> { pending: Map<id, {req, respond}>, ... }

/**
 * Watch one turn's CLI output for requests. emit(line) sends a stream line to the page;
 * write(text) writes to the CLI's stdin. Call handle(o) with every parsed stdout line
 * (it returns true for the control lines it consumed) and end() when the CLI exits.
 */
export function promptSession(job, { emit, write }) {
  // (Bypass: a tool asks only after a plan switched the mode, e.g. to Manual; it gets a card then)
  const readOnly = isReadOnly(job) && !isBypass(job);
  const pending = new Map(); // our short id -> { req, requestId, respond }
  jobs.set(job.id, { pending });
  const reply = (requestId, response) => write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }) + '\n');
  const handle = (o) => {
    if (o?.type === 'control_cancel_request') {
      // Claude Code gave up on a request (e.g. the turn was interrupted): close its card.
      for (const [id, p] of pending) if (p.requestId === o.request_id) { clearTimeout(p.timer); pending.delete(id); emit({ type: 'chatlens_permission_closed', id, reason: 'gone' }); }
      return true;
    }
    if (o?.type !== 'control_request') return false;
    const r = o.request || {};
    if (r.subtype !== 'can_use_tool') {
      write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: o.request_id, error: `ChatLens does not handle ${r.subtype}` } }) + '\n');
      return true;
    }
    const tool = String(r.tool_name || 'unknown');
    const req = { id: crypto.randomBytes(6).toString('hex'), kind: promptKind(tool), tool, input: r.input ?? {}, toolUseId: r.tool_use_id || null,
      description: r.description || undefined, reason: r.decision_reason || undefined,
      suggestions: Array.isArray(r.permission_suggestions) && r.permission_suggestions.length ? r.permission_suggestions : undefined, at: new Date().toISOString() };
    if (req.kind === 'permission' && readOnly) { reply(o.request_id, { behavior: 'deny', message: 'Not allowed: this chat is set to Read only in ChatLens.', interrupt: false }); return true; }
    let done = false;
    const respond = (answer) => {
      if (done) return; done = true;
      clearTimeout(entry.timer);
      pending.delete(req.id);
      reply(o.request_id, answer);
    };
    const mins = Math.round(PROMPT_TIMEOUT_MS / 60e3);
    const entry = { req, requestId: o.request_id, respond, timer: setTimeout(() => {
      respond({ behavior: 'deny', message: `Nobody answered this in ChatLens within ${mins >= 1 ? mins + ' minute' + (mins === 1 ? '' : 's') : Math.round(PROMPT_TIMEOUT_MS / 1000) + ' seconds'}, so it was not allowed.`, interrupt: false });
      emit({ type: 'chatlens_permission_closed', id: req.id, reason: 'timeout' });
    }, PROMPT_TIMEOUT_MS) };
    pending.set(req.id, entry);
    emit({ type: 'chatlens_permission_request', ...req });
    return true;
  };
  const end = () => {
    for (const p of pending.values()) clearTimeout(p.timer);
    pending.clear();
    if (jobs.get(job.id)?.pending === pending) jobs.delete(job.id);
  };
  return { handle, end };
}

/** Your answer for one open request. Returns false if it is no longer open. */
export function answerPrompt(jobId, reqId, decision) {
  const p = jobs.get(jobId)?.pending.get(reqId);
  if (!p) return false;
  p.respond(cliAnswer(p.req, decision));
  return true;
}

/** Your message as one stream-json input line (the CLI reads its stdin this way when it can ask you things). */
export function userLine(prompt, images = []) {
  const content = images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } }));
  content.push({ type: 'text', text: prompt || 'See the attached image' + (images.length > 1 ? 's.' : '.') });
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}
