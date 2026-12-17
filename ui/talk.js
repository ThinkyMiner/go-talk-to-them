/* gttt Talk panel: you, at Mission Control, talking to any resident. One file for every theme.

   Load it after live.js:  <script src="../../talk.js"></script>
   It draws a Talk button (bottom right) and a side panel. A theme may restyle it with CSS variables on :root:
     --talk-bg, --talk-ink, --talk-muted, --talk-line, --talk-accent, --talk-accent-ink, --talk-mine, --talk-font, --talk-radius

   - New conversation: pick who, type, send. A read-only worker answers from that folder; mailbox residents
     (ChatGPT, Hermes) get it the next time they check their mail.
   - In a conversation, a follow-up goes to the same resident with the thread so far; start with @Name to ask
     someone else in the same thread. You may open any thread on the board and step in.
   - Letters for you (an assistant asked you something) show first, with a badge on the button.
   - Add a folder: a repository joins the roster.
   - GTTT.card(residentId, anchorEl): the card a click on a character opens. Talk to it, or open its web app
     (state.residents[].web) in a new tab. Themes call it from their character's click.

   Every string from the hub may come from an assistant: it goes in with textContent, never innerHTML. */
(function () {
  'use strict';
  var G = window.GTTT;
  if (!G) return;
  var YOU = 'you@local';
  var st = null, isOpen = false, view = null, refresh = null, lastLines = '';

  var css = document.createElement('style');
  css.textContent = [
    '.gt-btn{position:fixed;right:16px;bottom:16px;z-index:2147483600;display:flex;align-items:center;gap:8px;height:44px;padding:0 18px;',
    'border-radius:22px;border:0;background:var(--talk-accent,#24493f);color:var(--talk-accent-ink,#fff);font:600 15px/1 var(--talk-font,system-ui,sans-serif);',
    'cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.18)}',
    '.gt-btn:focus-visible,.gt-panel :focus-visible{outline:2px solid var(--talk-accent,#24493f);outline-offset:2px}',
    '.gt-badge{min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#c2410c;color:#fff;font-size:12px;display:grid;place-items:center}',
    '.gt-panel{position:fixed;top:0;right:0;bottom:0;z-index:2147483601;width:min(440px,100vw);display:flex;flex-direction:column;',
    'background:var(--talk-bg,#fffdf8);color:var(--talk-ink,#1d1b17);font:15px/1.45 var(--talk-font,system-ui,sans-serif);',
    'border-left:1px solid var(--talk-line,#e4ded2);box-shadow:-12px 0 40px rgba(0,0,0,.14)}',
    '.gt-panel[hidden],.gt-btn[hidden],.gt-badge[hidden]{display:none}',
    '.gt-head{display:flex;align-items:center;gap:8px;padding:14px 60px 14px 16px;border-bottom:1px solid var(--talk-line,#e4ded2)}',
    '.gt-head h2{flex:1;margin:0;font-size:17px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.gt-x,.gt-back{border:0;background:none;color:inherit;font:inherit;cursor:pointer;padding:6px 8px;border-radius:8px}',
    '.gt-x{font-size:22px;line-height:1}',
    '.gt-x:hover,.gt-back:hover{background:var(--talk-line,#e4ded2)}',
    '.gt-body{flex:1;overflow:auto;padding:12px 16px}',
    '.gt-sec{margin:4px 0 18px}',
    '.gt-sec h3{margin:0 0 8px;font-size:13px;font-weight:600;color:var(--talk-muted,#6b665e)}',
    '.gt-item{display:block;width:100%;text-align:left;border:1px solid var(--talk-line,#e4ded2);background:transparent;color:inherit;',
    'font:inherit;padding:10px 12px;border-radius:var(--talk-radius,10px);margin-bottom:8px;cursor:pointer}',
    '.gt-item:hover{border-color:var(--talk-accent,#24493f)}',
    '.gt-item b{display:block;font-weight:600}',
    '.gt-item span{display:block;color:var(--talk-muted,#6b665e);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.gt-item.gt-for-you{border-color:#c2410c}',
    '.gt-empty{color:var(--talk-muted,#6b665e);margin:6px 0 14px}',
    '.gt-msg{margin:0 0 12px;max-width:88%}',
    '.gt-msg .gt-who{font-size:12px;color:var(--talk-muted,#6b665e);margin-bottom:3px}',
    '.gt-msg .gt-text{white-space:pre-wrap;word-wrap:break-word;padding:9px 12px;border-radius:var(--talk-radius,10px);',
    'background:rgba(0,0,0,.045)}',
    '.gt-msg.gt-mine{margin-left:auto}',
    '.gt-msg.gt-mine .gt-text{background:var(--talk-mine,#e4efe9)}',
    '.gt-msg.gt-note .gt-text{background:none;padding:0;color:var(--talk-muted,#6b665e);font-size:13px}',
    '.gt-foot{border-top:1px solid var(--talk-line,#e4ded2);padding:10px 16px 14px}',
    '.gt-row{display:flex;gap:8px;align-items:center;margin-bottom:8px}',
    '.gt-row label{font-size:13px;color:var(--talk-muted,#6b665e)}',
    '.gt-foot select,.gt-foot textarea,.gt-sec input,.gt-sec select{font:inherit;color:inherit;background:var(--talk-bg,#fffdf8);',
    'border:1px solid var(--talk-line,#e4ded2);border-radius:8px;padding:7px 9px}',
    '.gt-foot select{flex:1;min-width:0}',
    '.gt-foot textarea{display:block;width:100%;box-sizing:border-box;min-height:64px;max-height:200px;resize:vertical}',
    '.gt-send,.gt-add{border:0;border-radius:8px;padding:8px 16px;background:var(--talk-accent,#24493f);color:var(--talk-accent-ink,#fff);font:600 14px/1.2 inherit;cursor:pointer}',
    '.gt-send:disabled{opacity:.5;cursor:default}',
    '.gt-hint{flex:1;font-size:12px;color:var(--talk-muted,#6b665e)}',
    '.gt-err{color:#b42318;font-size:13px;margin-top:6px}',
    '.gt-err:empty{display:none}',
    '.gt-sec details summary{cursor:pointer;color:var(--talk-muted,#6b665e);font-size:13px}',
    '.gt-sec form{display:grid;gap:8px;margin-top:10px}',
    '.gt-sec form label{font-size:13px;display:flex;gap:6px;align-items:center}',
    '.gt-sec fieldset{border:0;margin:0;padding:0;display:grid;gap:4px}',
    '.gt-sec legend{font-size:13px;color:var(--talk-muted,#6b665e);padding:0;margin-bottom:4px}',
    '.gt-card p{margin:0 0 12px;font-size:13px;color:var(--talk-muted,#6b665e)}',
    '.gt-card{position:fixed;z-index:2147483602;width:280px;box-sizing:border-box;padding:14px;border-radius:var(--talk-radius,12px);',
    'background:var(--talk-bg,#fffdf8);color:var(--talk-ink,#1d1b17);font:15px/1.4 var(--talk-font,system-ui,sans-serif);',
    'border:1px solid var(--talk-line,#e4ded2);box-shadow:0 12px 32px rgba(0,0,0,.18)}',
    '.gt-card[hidden]{display:none}',
    '.gt-card b{display:block;font-size:16px}',
    '.gt-card>span{display:block;color:var(--talk-muted,#6b665e);font-size:13px;margin:2px 0 12px}',
    '.gt-acts{display:grid;gap:8px}',
    '.gt-acts button,.gt-acts a{display:block;text-align:center;text-decoration:none;border-radius:8px;padding:9px 12px;font:600 14px/1.2 var(--talk-font,system-ui,sans-serif);cursor:pointer}',
    '.gt-acts button{border:0;background:var(--talk-accent,#24493f);color:var(--talk-accent-ink,#fff)}',
    '.gt-acts a{border:1px solid var(--talk-line,#e4ded2);color:inherit;background:transparent}',
    '.gt-acts a:hover{border-color:var(--talk-accent,#24493f)}',
    '.gt-card :focus-visible{outline:2px solid var(--talk-accent,#24493f);outline-offset:2px}',
    '@media (prefers-reduced-motion:no-preference){.gt-panel{animation:gt-in .18s ease-out}@keyframes gt-in{from{transform:translateX(24px);opacity:0}}}'
  ].join('');
  document.head.appendChild(css);

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function hhmm(at) { var d = new Date(at); return isNaN(d) ? '' : d.toTimeString().slice(0, 5); }
  function byId(id) { return st && st.residents.filter(function (r) { return r.id === id; })[0]; }
  function nameOf(id) { var r = byId(id); return r ? r.name : id; }
  function others() { return st ? st.residents.filter(function (r) { return r.id !== YOU; }) : []; }

  // ---- the frame ----
  var btn = el('button', 'gt-btn');
  btn.type = 'button';
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', 'gt-panel');
  var btnLabel = el('span', null, 'Talk'), badge = el('span', 'gt-badge');
  badge.hidden = true;
  btn.appendChild(btnLabel); btn.appendChild(badge);

  var panel = el('aside', 'gt-panel');
  panel.id = 'gt-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Talk to your assistants');
  var head = el('div', 'gt-head'), back = el('button', 'gt-back', '← All'), title = el('h2'), close = el('button', 'gt-x', '×');
  back.type = close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  head.appendChild(back); head.appendChild(title); head.appendChild(close);
  var body = el('div', 'gt-body');
  var listBox = el('div'), folderSec = null;   // the folder form lives across renders, so typing in it survives updates

  var foot = el('form', 'gt-foot');
  var toRow = el('div', 'gt-row'), toLabel = el('label', null, 'To'), to = el('select');
  to.id = 'gt-to'; toLabel.htmlFor = 'gt-to';
  toRow.appendChild(toLabel); toRow.appendChild(to);
  var text = el('textarea');
  text.setAttribute('aria-label', 'Message');
  var sendRow = el('div', 'gt-row'), hint = el('span', 'gt-hint'), send = el('button', 'gt-send', 'Send');
  sendRow.style.margin = '8px 0 0';
  sendRow.appendChild(hint); sendRow.appendChild(send);
  var err = el('div', 'gt-err');
  err.setAttribute('role', 'status');
  foot.appendChild(toRow); foot.appendChild(text); foot.appendChild(sendRow); foot.appendChild(err);
  panel.appendChild(head); panel.appendChild(body); panel.appendChild(foot);

  var cardEl = el('div', 'gt-card'), cardFor = null, cardFrom = null;
  cardEl.setAttribute('role', 'dialog');
  cardEl.hidden = true;
  function mount() { document.body.appendChild(btn); document.body.appendChild(panel); document.body.appendChild(cardEl); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();

  function setOpen(v) {
    isOpen = v; panel.hidden = !v; btn.hidden = v;
    btn.setAttribute('aria-expanded', String(v));
    if (v) { render(); text.focus(); } else btn.focus();
  }
  btn.addEventListener('click', function () { setOpen(true); });
  close.addEventListener('click', function () { setOpen(false); });
  back.addEventListener('click', function () { view = null; render(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!cardEl.hidden) closeCard(true); else if (isOpen) setOpen(false);
  });
  text.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); foot.requestSubmit(); }
  });

  // ---- what the board knows ----
  function letters() {   // open asks addressed to you
    return st ? st.transit.filter(function (t) { return t.to === YOU && t.kind === 'ask' && t.state !== 'needs_pass'; }) : [];
  }
  function threads() {   // newest first, one entry per thread
    if (!st) return [];
    var seen = {}, out = [];
    st.transit.concat(st.recent).sort(function (a, b) { return b.at < a.at ? -1 : 1; }).forEach(function (t) {
      var x = seen[t.thread];
      if (!x) { x = seen[t.thread] = { thread: t.thread, ticket: t.ticket, at: t.at, subject: t.subject, people: {}, open: false }; out.push(x); }
      x.people[t.from] = 1; x.people[t.to] = 1;
      x.subject = t.subject;   // the oldest ticket we know of names the thread
      if (st.transit.indexOf(t) >= 0) x.open = true;
    });
    return out;
  }
  function peopleLine(ids) { return Object.keys(ids).map(nameOf).join(' · '); }

  // ---- render ----
  function render() {
    var n = letters().length;
    badge.hidden = !n; badge.textContent = String(n);
    btn.setAttribute('aria-label', n ? 'Talk, ' + n + ' letter' + (n > 1 ? 's' : '') + ' for you' : 'Talk');
    if (!isOpen || !st) return;
    back.hidden = !view;
    fillTo();
    if (view) { title.textContent = view.title || 'Conversation'; loadThread(); }
    else { title.textContent = 'Talk'; listView(); }
    composeHint();
  }

  var toKey = '';
  function fillTo() {
    var keep = to.value, list = others();
    var want = (view && view.to) || keep || (list[0] && list[0].id);
    var key = list.map(function (r) { return r.id + '|' + r.name; }).join(',');
    if (key !== toKey) {
      toKey = key;
      while (to.firstChild) to.removeChild(to.firstChild);
      list.forEach(function (r) {
      var o = el('option', null, r.name + ' · ' + r.label + (r.reach === 'mailbox' ? ' (mailbox)' : ''));
        o.value = r.id;
        to.appendChild(o);
      });
    }
    if (want && byId(want) && to.value !== want) to.value = want;
  }

  function replyTarget() {   // in a thread with an open ask to you, the composer answers it
    if (!view || !st) return null;
    return st.transit.filter(function (t) { return t.thread === view.thread && t.to === YOU && t.kind === 'ask'; })[0] || null;
  }

  function composeHint() {
    var r = replyTarget();
    toRow.hidden = !!r;
    var who = byId(to.value);
    text.placeholder = r ? 'Answer ' + nameOf(r.from) + '…' : who ? 'Ask ' + who.name + '…' : 'Add a folder below first';
    hint.textContent = r ? 'Your answer goes back to ' + nameOf(r.from) + '.'
      : who && who.reach === 'mailbox' ? who.name + ' reads it the next time it checks its mail.'
      : view ? 'Start with @Name to ask someone else in this thread.' : 'Enter sends, Shift+Enter for a new line.';
    send.textContent = r ? 'Answer' : 'Send';
    send.disabled = !r && !who;
  }
  to.addEventListener('change', function () { if (view) view.to = to.value; composeHint(); });

  function listView() {
    if (!folderSec) folderSec = folderForm();
    if (listBox.parentNode !== body) { while (body.firstChild) body.removeChild(body.firstChild); body.appendChild(listBox); body.appendChild(folderSec); }
    while (listBox.firstChild) listBox.removeChild(listBox.firstChild);
    var ls = letters();
    if (ls.length) {
      var s1 = el('div', 'gt-sec'); s1.appendChild(el('h3', null, 'Letters for you'));
      ls.forEach(function (t) {
        var b = el('button', 'gt-item gt-for-you'); b.type = 'button';
        b.appendChild(el('b', null, nameOf(t.from) + ' asks you'));
        b.appendChild(el('span', null, t.subject));
        b.addEventListener('click', function () { openThread(t.ticket, t.thread, { [t.from]: 1, [YOU]: 1 }, t.from); });
        s1.appendChild(b);
      });
      listBox.appendChild(s1);
    }
    var s2 = el('div', 'gt-sec'); s2.appendChild(el('h3', null, 'Conversations'));
    var ts = threads();
    if (!ts.length) s2.appendChild(el('p', 'gt-empty', 'No letters yet. Pick someone below and ask them something.'));
    ts.forEach(function (x) {
      var b = el('button', 'gt-item'); b.type = 'button';
      b.appendChild(el('b', null, peopleLine(x.people) + (x.open ? ' · open' : '')));
      b.appendChild(el('span', null, hhmm(x.at) + ' · ' + x.subject));
      b.addEventListener('click', function () {
        var other = Object.keys(x.people).filter(function (id) { return id !== YOU; })[0];
        openThread(x.ticket, x.thread, x.people, x.people[YOU] ? other : null);
      });
      s2.appendChild(b);
    });
    listBox.appendChild(s2);
  }

  function folderForm() {   // every assistant that answers from a read-only copy, side by side; you tick who joins
    var sec = el('div', 'gt-sec'), d = el('details'), f = el('form');
    d.appendChild(el('summary', null, 'Add a folder'));
    var path = el('input'); path.placeholder = '~/Developer/payments-api'; path.setAttribute('aria-label', 'Folder path'); path.required = true;
    var who = el('fieldset'), boxes = [];
    who.appendChild(el('legend', null, 'Who answers questions about it'));
    (st.assistants || []).filter(function (a) { return a.worker; }).forEach(function (a) {
      var lab = el('label'), cb = el('input'); cb.type = 'checkbox'; cb.value = a.id;
      cb.checked = a.installed !== false && !a.needs; cb.disabled = a.installed === false;
      lab.appendChild(cb); lab.appendChild(document.createTextNode(a.label + (a.installed === false ? ' (not installed)' : a.needs ? ' (needs setup)' : '')));
      if (a.needs) lab.title = a.needs;
      who.appendChild(lab); boxes.push(cb);
    });
    var lab = el('label'), out = el('input'); out.type = 'checkbox';
    lab.appendChild(out); lab.appendChild(document.createTextNode('ChatGPT and other outside assistants may ask it too'));
    var add = el('button', 'gt-add', 'Add'), msg = el('div', 'gt-err');
    f.appendChild(path); f.appendChild(who); f.appendChild(lab); f.appendChild(add); f.appendChild(msg);
    f.addEventListener('submit', function (e) {
      e.preventDefault(); msg.textContent = '';
      var picked = boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; });
      if (!picked.length) { msg.style.color = ''; msg.textContent = 'Tick at least one assistant.'; return; }
      add.disabled = true;
      var done = [];
      picked.reduce(function (p, rt) {   // one at a time, so the names they get are stable
        return p.then(function () { return G.addFolder(path.value, rt, out.checked).then(function (r) { done.push(r); }); });
      }, Promise.resolve()).then(function () {
        msg.style.color = 'inherit';
        msg.textContent = done.map(function (r) { return r.name + ' (' + r.id + ')'; }).join(', ') + ' joined' +
          (out.checked ? '; outside assistants may ask.' : ', for this machine only.');
        path.value = ''; if (done[0]) to.value = done[0].id;
      }, function (e2) { msg.style.color = ''; msg.textContent = e2.message; }).then(function () { add.disabled = false; });
    });
    d.appendChild(f); sec.appendChild(d);
    return sec;
  }

  function openThread(ticket, thread, people, toId) {
    view = { ticket: ticket, thread: thread, people: people || {}, title: peopleLine(people || {}), to: toId || null };
    lastLines = '';
    while (body.firstChild) body.removeChild(body.firstChild);
    render();
  }

  var SHOW = { ask: 1, answer: 1, summary: 1, refused: 1, failed: 1, expired: 1, needs_pass: 1 };
  function loadThread() {
    clearTimeout(refresh);
    var v = view;
    refresh = setTimeout(function () {
      G.thread(v.ticket).then(function (t) {
        if (view !== v) return;
        drawThread(t.lines.filter(function (l) { return SHOW[l.kind]; }));
      }, function (e) { if (view === v) err.textContent = e.message; });
    }, 120);
  }

  function drawThread(lines) {
    var pending = st.transit.filter(function (t) { return t.thread === view.thread; });
    var key = JSON.stringify(lines) + JSON.stringify(pending.map(function (t) { return t.ticket + t.state + t.reason; }));
    if (key === lastLines) return;
    lastLines = key;
    var atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    while (body.firstChild) body.removeChild(body.firstChild);
    lines.forEach(function (l) {
      var mine = l.who.indexOf('You →') === 0, note = l.who === 'hub' || l.who === 'reader';
      var m = el('div', 'gt-msg' + (mine ? ' gt-mine' : '') + (note ? ' gt-note' : ''));
      m.appendChild(el('div', 'gt-who', (note ? '' : l.who + ' · ') + hhmm(l.at)));
      m.appendChild(el('div', 'gt-text', l.text));
      body.appendChild(m);
    });
    pending.forEach(function (t) {
      var m = el('div', 'gt-msg gt-note');
      m.appendChild(el('div', 'gt-text', nameOf(t.kind === 'ask' ? t.to : t.from) + ': ' + (t.reason || t.state) + '…'));
      body.appendChild(m);
    });
    if (atEnd || lines.length < 3) body.scrollTop = body.scrollHeight;
  }

  // ---- send ----
  function mention(q) {   // "@Marlow do you agree?" asks Marlow; longest name first, so "Wren (2)" beats "Wren"
    if (q.charAt(0) !== '@') return null;
    var low = q.slice(1).toLowerCase();
    var hit = others().slice().sort(function (a, b) { return b.name.length - a.name.length; }).filter(function (r) {
      return low.indexOf(r.name.toLowerCase()) === 0;
    })[0];
    return hit ? { id: hit.id, rest: q.slice(1 + hit.name.length).replace(/^[\s,:]+/, '') } : null;
  }

  foot.addEventListener('submit', function (e) {
    e.preventDefault();
    var q = text.value.trim();
    if (!q || send.disabled) return;
    err.textContent = '';
    var r = replyTarget(), m = r ? null : mention(q), target = m ? m.id : to.value;
    if (m) q = m.rest;
    if (!q) { err.textContent = 'Write the question after the name.'; return; }
    send.disabled = true;
    var p = r ? G.reply(r.ticket, q) : G.ask(target, q, view ? view.thread : undefined);
    p.then(function (res) {
      if (res.status === 'refused') { err.textContent = res.reason; return; }
      text.value = '';
      if (r) return render();
      var people = {}; people[YOU] = 1; people[target] = 1;
      if (view) { view.to = target; view.ticket = res.ticket || view.ticket; view.people[target] = 1; view.title = peopleLine(view.people); lastLines = ''; render(); }
      else openThread(res.ticket, res.thread, people, target);
    }, function (e2) { err.textContent = e2.message; }).then(function () { composeHint(); });
  });

  // ---- a resident's card: what a click on a character opens ----
  function openWith(id) {   // the Talk panel, a new conversation with this resident
    view = null;
    if (!isOpen) setOpen(true); else render();
    if (byId(id) && id !== YOU) to.value = id;
    composeHint(); text.focus();
  }
  function closeCard(refocus) {
    if (cardEl.hidden) return;
    cardEl.hidden = true; cardFor = null;
    if (refocus && cardFrom && cardFrom.focus) cardFrom.focus();
  }
  G.card = function (id, anchor) {
    var r = byId(id);
    if (!r) return;
    if (cardFor === id && !cardEl.hidden) return closeCard(true);   // a second click on the same character closes it
    cardFor = id; cardFrom = anchor || null;
    while (cardEl.firstChild) cardEl.removeChild(cardEl.firstChild);
    cardEl.setAttribute('aria-label', r.name);
    cardEl.appendChild(el('b', null, r.name));
    cardEl.appendChild(el('span', null, r.label + ' · ' + r.status_text));
    var a0 = (st.assistants || []).filter(function (a) { return a.id === r.runtime; })[0];
    var how = id === YOU ? 'Assistants on this machine can ask you; their letters show in Talk.'
      : r.reach === 'summon' ? 'Answers from a fresh read-only copy of ' + (r.workspace || 'its folder') + ', and remembers the thread.'
      : r.place === 'outside' ? 'Gets your letters in its mailbox and answers the next time you open it.'
      : (a0 && a0.why) || 'Answers from its own mailbox, the next time you use it.';
    cardEl.appendChild(el('p', null, how));
    if (r.needs) cardEl.appendChild(el('p', null, 'It cannot answer yet: ' + r.needs + ' Fix that, then run gttt doctor.'));
    var acts = el('div', 'gt-acts'), talk = el('button', null, id === YOU ? 'Open Talk' : 'Talk to ' + r.name);
    talk.type = 'button';
    talk.addEventListener('click', function () { closeCard(false); openWith(id); });
    acts.appendChild(talk);
    if (r.web && /^https:\/\/[^\s"'<>]+$/.test(r.web.url)) {   // from runtimes.ts, but checked like any hub string
      var a = el('a', null, 'Open ' + r.web.label + ' ↗');
      a.href = r.web.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.addEventListener('click', function () { closeCard(false); });
      acts.appendChild(a);
    }
    cardEl.appendChild(acts);
    cardEl.hidden = false;
    placeCard();
    talk.focus({ preventScroll: true });
  };
  function placeCard() {   // under the character, or above it when there is no room below
    if (cardEl.hidden) return;
    var a = cardFrom, b = a && a.isConnected && a.getBoundingClientRect ? a.getBoundingClientRect() : { left: innerWidth / 2, width: 0, top: innerHeight / 2, bottom: innerHeight / 2 };
    var h = cardEl.offsetHeight, y = b.bottom + 8;
    if (y + h > innerHeight - 8) y = b.top - h - 8;
    cardEl.style.left = Math.max(8, Math.min(innerWidth - 288, b.left + b.width / 2 - 140)) + 'px';
    cardEl.style.top = Math.max(8, Math.min(innerHeight - h - 8, y)) + 'px';
  }
  document.addEventListener('click', function (e) {   // a click anywhere else closes the card
    if (!cardEl.hidden && !cardEl.contains(e.target) && !(cardFrom && cardFrom.contains(e.target))) closeCard(false);
  }, true);
  addEventListener('resize', placeCard);
  addEventListener('scroll', placeCard, true);

  G.subscribe(function (s) { st = s; render(); });
})();
