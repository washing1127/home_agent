/* global location, document, CSSStyleSheet, Blob, URL */
(() => (css, icon, version) => {
  if (location.origin !== 'https://home.washing.space' || location.pathname !== '/') return false;
  if (!document.querySelector('#root main')) return false;
  if (!document.getElementById('home-android-theme')) {
    const sheet = new CSSStyleSheet();
    const logo = URL.createObjectURL(new Blob([icon], {type: 'image/svg+xml'}));
    sheet.replaceSync(css + 'html .invite-view .brand-mark { content: url("' + logo + '"); }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    const meta = document.createElement('meta');
    meta.id = 'home-android-theme';
    if (version) meta.content = version;
    document.head.append(meta);
    document.addEventListener("click", event => {
      const link = event.target.closest?.("a[target=_blank]");
      if (link && link.origin === location.origin && link.pathname.startsWith("/api/v1/attachments/")) link.target = "_self";
    }, true);
  }
  return true;
})()
