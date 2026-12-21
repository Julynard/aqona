// Aqona's one pop-up, in place of the browser's alert(), confirm() and prompt() (design: canvas row 11, "Pop-ups").
// A static file (public/modal.js) for the counter page, the owner app and the admin page. Built on <dialog>.showModal(): Esc closes,
// focus stays inside and the page behind can't be clicked. Enter = the main button. Errors show inside the open pop-up.
//
//   aqAsk(o)     -> the typed text, or null (cancelled). o.label, o.value, o.placeholder, o.hint, o.maxLength
//   aqConfirm(o) -> true / false. o.tone 'danger' = red main button.
//   aqNotice(o)  -> resolves when closed (one OK button). A plain string works: aqNotice('Saved.')
//   aqError(message) -> an error notice (red header) with the message as its body.
//   aqCopy(title, text) -> shows the text selected, for when the clipboard isn't allowed.
// Common: o.kicker (small label), o.title, o.body, o.strong (bold end of the body), o.icon, o.primary, o.secondary.
// o.action(value): optional async work run while the pop-up shows "Working…"; if it throws, its message shows in the
// pop-up and it stays open; if it succeeds the pop-up closes and resolves with true (or the typed text).
(() => {
  const ICONS = {
    plus: 'M12 5v14M5 12h14',
    trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6',
    userMinus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 11h-6',
    newDay: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
    alert: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
    info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
    link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  };
  const css = `
.aqm{width:min(440px,calc(100vw - 32px));max-width:none;padding:0;border:3px solid #0A2A4A;border-radius:8px;background:#fff;color:#0A2A4A;box-shadow:0 24px 60px rgba(10,42,74,.35);font-family:Inter,system-ui,sans-serif;text-align:left}
.aqm::backdrop{background:rgba(10,42,74,.45)}
.aqm .aqm-h{position:relative;padding:20px 64px 18px 24px;border-bottom:2px dashed #0A2A4A;background:#CFE4F5}
.aqm.danger .aqm-h,.aqm.error .aqm-h{background:#FEE4E2}
.aqm .aqm-x{position:absolute;top:10px;right:10px;width:44px;height:44px;border:0;border-radius:6px;background:transparent;color:#0A2A4A;display:flex;align-items:center;justify-content:center;cursor:pointer}
.aqm .aqm-x:hover{background:rgba(10,42,74,.08)}
.aqm .aqm-k{display:flex;align-items:center;gap:10px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}
.aqm .aqm-i{width:32px;height:32px;flex:none;border-radius:50%;background:#fff;border:2px solid #0A2A4A;display:flex;align-items:center;justify-content:center;color:#0A2A4A}
.aqm.danger .aqm-i,.aqm.error .aqm-i{color:#B42318}
.aqm h2{margin:12px 0 0;font-family:Anton,Impact,sans-serif;font-weight:400;font-size:30px;line-height:1.1;overflow-wrap:anywhere}
.aqm form{margin:0;padding:20px 24px 24px;display:flex;flex-direction:column;gap:16px}
.aqm .aqm-b{margin:0;font-size:15px;line-height:1.5;color:#33506E;white-space:pre-line;overflow-wrap:anywhere}
.aqm .aqm-b b{color:#0A2A4A}
.aqm label{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:800}
.aqm input{font:inherit;font-size:16px;font-weight:600;min-height:48px;padding:0 12px;width:100%;box-sizing:border-box;border:2px solid #0A2A4A;border-radius:6px;background:#fff;color:#0A2A4A;outline:none}
.aqm input:focus{border-color:#0B6FB8;box-shadow:0 0 0 3px rgba(11,111,184,.28)}
.aqm input[readonly]{background:#F6F7F9}
.aqm .aqm-fl.need::after{content:' *';color:#B42318}
.aqm .aqm-hint{font-size:13px;font-weight:400;line-height:1.4;color:#4B5563}
.aqm .aqm-e{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border-radius:6px;background:#FEE4E2;color:#912018;font-size:14px;font-weight:600;line-height:1.4}
.aqm .aqm-btns{display:flex;justify-content:flex-end;gap:10px;margin-top:4px}
.aqm button.aqm-2,.aqm button.aqm-1{font:inherit;font-size:15px;font-weight:800;min-height:48px;padding:0 20px;border:2px solid #0A2A4A;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px}
.aqm button.aqm-2{background:#fff;color:#0A2A4A}
.aqm button.aqm-2:hover{background:#F6F7F9}
.aqm button.aqm-1{background:#0A2A4A;color:#fff}
.aqm.danger button.aqm-1{background:#D92D20}
.aqm button.aqm-1:disabled{background:#E3E6EA;color:#4B5563;border-color:#CBD0D6;cursor:not-allowed}
.aqm button:focus-visible{outline:3px solid #0B6FB8;outline-offset:2px}
.aqm .aqm-spin{animation:aqmSpin .8s linear infinite}
@keyframes aqmSpin{to{transform:rotate(360deg)}}
.aqm .aqm-hide{display:none}
.aqm select{font:inherit;font-size:16px;font-weight:600;min-height:48px;padding:0 10px;width:100%;box-sizing:border-box;border:2px solid #0A2A4A;border-radius:6px;background:#fff;color:#0A2A4A}
.aqm .aqm-row{display:flex;gap:8px}.aqm .aqm-row input{flex:1;min-width:0}
.aqm .aqm-ok{padding:10px 12px;border-radius:6px;background:#DCFCE7;color:#14532D;font-size:14px;font-weight:600;line-height:1.4}
@media (max-width:520px){.aqm{width:calc(100vw - 24px)}.aqm .aqm-btns{flex-direction:column-reverse}.aqm .aqm-btns button{width:100%}.aqm h2{font-size:26px}}
@media (prefers-reduced-motion:reduce){.aqm .aqm-spin{animation:none}}`;
  const svg = (d, size, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}><path d="${d}"/></svg>`;
  let dlg = null, queue = Promise.resolve();

  // The look is added once, when this file loads: page-made pop-ups (class "aqm", like the Team invite) use it too.
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function build(){
    dlg = document.createElement('dialog'); dlg.id = 'aqm'; dlg.className = 'aqm'; dlg.setAttribute('aria-labelledby', 'aqmTitle');
    dlg.innerHTML = '<div class="aqm-h"><button type="button" class="aqm-x" aria-label="Close">' + svg('M18 6 6 18M6 6l12 12', 20) + '</button>' +
      '<div class="aqm-k"><span class="aqm-i"></span><span class="aqm-kt"></span></div><h2 id="aqmTitle"></h2></div>' +
      '<form method="dialog" novalidate><p class="aqm-b" id="aqmBody"></p>' +
      '<label class="aqm-f"><span class="aqm-fl"></span><input id="aqmInput" type="text" autocomplete="off"><span class="aqm-hint"></span></label>' +
      '<div class="aqm-e aqm-hide" role="alert">' + svg('M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 8v5M12 16h.01', 18, ' style="flex:none;margin-top:1px"') + '<span></span></div>' +
      '<div class="aqm-btns"><button type="button" class="aqm-2"></button><button type="submit" class="aqm-1"></button></div></form>';
    document.body.appendChild(dlg);
  }

  // One pop-up at a time; a second call waits for the first to close.
  function open(kind, o){
    const run = () => new Promise((resolve) => {
      if (!dlg) build();
      const q = (s) => dlg.querySelector(s);
      const tone = o.tone || (kind === 'notice' && o.error ? 'error' : 'info');
      const field = kind === 'ask' || kind === 'copy';
      const input = q('#aqmInput'), main = q('.aqm-1'), second = q('.aqm-2'), err = q('.aqm-e');
      let busy = false;
      dlg.className = 'aqm ' + tone;
      dlg.setAttribute('role', kind === 'confirm' || tone === 'error' ? 'alertdialog' : 'dialog');
      q('.aqm-i').innerHTML = svg(ICONS[o.icon] || ICONS[tone === 'danger' || tone === 'error' ? 'alert' : kind === 'copy' ? 'link' : 'info'], 18);
      q('.aqm-kt').textContent = o.kicker || '';
      q('#aqmTitle').textContent = o.title || '';
      const body = q('#aqmBody'); body.textContent = o.body || '';
      if (o.strong) { const b = document.createElement('b'); b.textContent = (o.body ? ' ' : '') + o.strong; body.appendChild(b); }
      body.classList.toggle('aqm-hide', !o.body && !o.strong);
      q('.aqm-f').classList.toggle('aqm-hide', !field);
      q('.aqm-fl').textContent = o.label || ''; q('.aqm-fl').classList.toggle('need', kind === 'ask');
      q('.aqm-hint').textContent = o.hint || ''; q('.aqm-hint').classList.toggle('aqm-hide', !o.hint);
      input.value = o.value == null ? '' : String(o.value);
      input.placeholder = o.placeholder || '';
      input.readOnly = kind === 'copy';
      if (o.maxLength) input.maxLength = o.maxLength; else input.removeAttribute('maxlength');
      err.classList.add('aqm-hide');
      const label = o.primary || (kind === 'ask' ? 'Save' : kind === 'confirm' ? 'Yes' : kind === 'copy' ? 'Done' : 'OK');
      const twoButtons = kind === 'ask' || kind === 'confirm';
      second.textContent = o.secondary || 'Cancel';
      second.classList.toggle('aqm-hide', !twoButtons);
      const sync = () => {
        main.disabled = busy || (kind === 'ask' && !input.value.trim());
        main.innerHTML = busy ? svg('M21 12a9 9 0 1 1-6.2-8.6', 16, ' class="aqm-spin"') + '<span></span>' : '<span></span>';
        main.querySelector('span').textContent = busy ? (o.busyLabel || 'Working…') : label;
        main.setAttribute('aria-busy', String(busy));
        second.disabled = busy;
      };
      sync();
      const finish = (value) => {
        dlg.onsubmit = dlg.oncancel = input.oninput = second.onclick = q('.aqm-x').onclick = null;
        dlg.close(); resolve(value);
      };
      const cancel = () => { if (!busy) finish(kind === 'ask' ? null : kind === 'confirm' ? false : undefined); };
      input.oninput = sync;
      second.onclick = cancel;
      q('.aqm-x').onclick = cancel;
      dlg.oncancel = (e) => { e.preventDefault(); cancel(); }; // Esc
      dlg.onsubmit = async (e) => {
        e.preventDefault();
        if (main.disabled) return;
        const value = kind === 'ask' ? input.value.trim() : true;
        if (!o.action) return finish(kind === 'confirm' || kind === 'ask' ? value : undefined);
        busy = true; err.classList.add('aqm-hide'); sync();
        try { await o.action(value); busy = false; finish(value); }
        catch (x) {
          busy = false; sync();
          err.querySelector('span').textContent = (x && x.message) || 'Something went wrong. Please try again.';
          err.classList.remove('aqm-hide');
        }
      };
      dlg.showModal();
      // A dangerous action starts on Cancel, so a stray Enter doesn't delete anything.
      if (field) { input.focus(); input.select(); } else (tone === 'danger' && twoButtons ? second : main).focus();
    });
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }
  const opts = (o) => (typeof o === 'string' ? { title: o } : o || {});
  window.aqAsk = (o) => open('ask', opts(o));
  window.aqConfirm = (o) => open('confirm', opts(o));
  window.aqNotice = (o) => open('notice', opts(o));
  window.aqError = (msg) => open('notice', { tone: 'error', kicker: 'Something went wrong', title: 'That didn’t work.', body: String(msg || 'Please try again.') });
  window.aqCopy = (title, text) => open('copy', { kicker: 'Copy', title, value: text, hint: 'Press and hold (or Ctrl+C) to copy.', icon: 'link' });
})();
