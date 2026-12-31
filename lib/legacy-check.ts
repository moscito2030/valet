// The HTML parser must run this even when the browser cannot parse Next's runtime.
export const compatibilityCheck = (page: 'club' | 't') => `<script>(function(){
  try {
    if ('noModule' in document.createElement('script') && 'AbortController' in window &&
        'fromEntries' in Object && window.Promise && Promise.prototype.finally && window.globalThis) {
      new Function('var x; x ??= x?.y ?? 0');
      return;
    }
  } catch (e) {}
  location.replace('/${page}-legacy.html' + location.search + location.hash);
})();</script>`;
