// Form messages, the same on every signed-in page, sign-in and checkout: a problem shows right after its field, never
// beside the button. A static file (public/fields.js). Forms that use it have `novalidate`, so the browser's own
// bubbles don't show too.
//
//   aqField(input, message) -> shows the message after the field ('' clears it). Typing in the field clears it too.
//   aqFields(scope)         -> checks every visible field in `scope`; marks each bad one, focuses the first; true = all fine.
//   aqFieldFocus(input, message) -> aqField, then focuses the field (e.g. the server refused it).
// Words come from the field: data-need = "it's empty", data-bad = "it's not right".
// data-f on an element around the field (a row with a Show button, a sentence) puts the message after that element.
// Labels of required fields carry <span class="req" aria-hidden="true">*</span>; the field itself has `required`.
(() => {
  const st = document.createElement('style');
  st.textContent = `.req{color:#B42318;font-weight:800;margin-left:3px}
.fe{display:block;margin:0;color:#B42318;font-size:14px;font-weight:700;line-height:1.4}
input[aria-invalid=true]{border-color:#B42318!important}`;
  document.head.appendChild(st);
  let n = 0;
  const errOf = (input) => input._fe || null;
  window.aqField = (input, message) => {
    let el = errOf(input);
    if (!message) {
      if (el) { el.remove(); input._fe = null; }
      input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby');
      return;
    }
    if (!el) {
      el = document.createElement('span'); el.className = 'fe'; el.id = 'fe' + (++n); el.setAttribute('role', 'alert');
      (input.closest('[data-f]') || input).after(el);
      input._fe = el;
    }
    el.textContent = message;
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', el.id);
  };
  window.aqFieldFocus = (input, message) => { window.aqField(input, message); input.focus(); };
  const problem = (input) => {
    if (input.required && input.type !== 'checkbox' && !input.value.trim() && !input.validity.badInput) return input.dataset.need || 'Please fill this in.';
    if (input.checkValidity()) return '';
    return input.dataset.bad || (input.type === 'email' ? 'Type a full email, like name@example.com.' : 'Please check this.');
  };
  window.aqFields = (scope) => {
    let first = null;
    for (const input of scope.querySelectorAll('input,textarea')) {
      const seen = !input.disabled && !input.readOnly && input.getClientRects().length > 0;
      const p = seen ? problem(input) : '';
      window.aqField(input, p);
      if (p && !first) first = input;
    }
    if (first) first.focus();
    return !first;
  };
  for (const type of ['input', 'change']) document.addEventListener(type, (e) => { if (e.target._fe) window.aqField(e.target, ''); });
})();
