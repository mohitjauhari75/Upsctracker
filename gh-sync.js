/* gh-sync.js — cross-device progress sync for the UPSC Syllabus Tracker,
   using a single private GitHub Gist as the shared data store.
   Include this script on every page (main.html + all subject pages). */
(function(){
  const CFG_KEY   = 'ghsync-cfg-v1';   // { token, gistId } — stays local to this browser
  const FILE_NAME = 'upsc-progress.json';

  // FIX: instead of a single debounce timer that gets silently cancelled
  // when the page navigates/closes, we keep a queue of "not yet pushed"
  // data and force-flush it whenever the tab is hidden, backgrounded, or
  // unloaded — not just after a fixed delay.
  let pendingData = {};       // storageKey -> latest records waiting to be pushed
  let debounceTimer = null;

  function getCfg(){
    try{ return JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); }catch(e){ return null; }
  }
  function setCfg(c){ localStorage.setItem(CFG_KEY, JSON.stringify(c)); }

  function setBadge(text){
    const b = document.getElementById('ghSyncBadge');
    if(b) b.textContent = text;
  }

  // Listen for localStorage changes from other tabs/pages
  window.addEventListener('storage', (e)=>{
    if(e.key === CFG_KEY && e.newValue){
      console.log('[ghSync] Config updated from another tab');
    }
  });

  async function ensureConfigured(promptIfMissing){
    let cfg = getCfg();
    if(cfg && cfg.token && cfg.gistId) return cfg;
    if(!promptIfMissing) return null;

    const token = prompt(
      'GitHub Sync Setup\n\n' +
      'Paste a GitHub Personal Access Token with "gist" scope.\n' +
      '(Create one at github.com → Settings → Developer settings → Fine-grained/Classic tokens)'
    );
    if(!token) return null;

    let gistId = prompt(
      'Gist ID\n\n' +
      'Leave this BLANK the very first time you set up sync — a new private Gist will be created for you.\n' +
      'On every OTHER device, paste the same Gist ID you got the first time.'
    ) || '';

    if(!gistId){
      try{
        const res = await fetch('https://api.github.com/gists', {
          method:'POST',
          headers:{ 'Authorization':'token '+token, 'Content-Type':'application/json' },
          body: JSON.stringify({
            description:'UPSC Syllabus Tracker — progress data',
            public:false,
            files:{ [FILE_NAME]: { content:'{}' } }
          })
        });
        const data = await res.json();
        if(!data.id){ alert('Could not create Gist. Please check your token and try again.'); return null; }
        gistId = data.id;
        alert(
          'New Gist created!\n\nGist ID: ' + gistId + '\n\n' +
          'Save this ID somewhere safe. Enter the SAME token + this SAME Gist ID on every other device to sync progress.'
        );
      }catch(e){
        alert('Gist creation failed: ' + e.message);
        return null;
      }
    }

    cfg = { token, gistId };
    setCfg(cfg);
    setBadge('☁️ Sync connected');
    return cfg;
  }

  async function fetchAll(cfg, retries=3){
    for(let i=0; i<retries; i++){
      try{
        const res = await fetch('https://api.github.com/gists/' + cfg.gistId, {
          headers:{ 'Authorization':'token ' + cfg.token }
        });
        if(!res.ok) throw new Error('Gist fetch failed (' + res.status + ')');
        const data = await res.json();
        const file = data.files && data.files[FILE_NAME];
        return file ? (JSON.parse(file.content || '{}')) : {};
      }catch(e){
        if(i === retries-1) throw e;
        await new Promise(r => setTimeout(r, 500 * (i+1)));
      }
    }
  }

  // keepalive:true lets this fetch finish even if the page is being
  // navigated away from / closed right after we start it.
  async function pushAll(cfg, all, opts={}){
    const retries = opts.retries || 3;
    for(let i=0; i<retries; i++){
      try{
        const res = await fetch('https://api.github.com/gists/' + cfg.gistId, {
          method:'PATCH',
          headers:{ 'Authorization':'token ' + cfg.token, 'Content-Type':'application/json' },
          body: JSON.stringify({ files:{ [FILE_NAME]: { content: JSON.stringify(all) } } }),
          keepalive: !!opts.keepalive
        });
        if(!res.ok) throw new Error('Push failed (' + res.status + ')');
        return res;
      }catch(e){
        if(i === retries-1) throw e;
        // keepalive requests shouldn't wait around retrying — page may be gone
        if(opts.keepalive) throw e;
        await new Promise(r => setTimeout(r, 500 * (i+1)));
      }
    }
  }

  // Pushes everything currently queued in pendingData in ONE request.
  // Called both by the normal debounce timer and by the emergency
  // flush-on-hide/unload handlers below.
  async function flushPending(keepalive){
    const keys = Object.keys(pendingData);
    if(keys.length === 0) return;
    const cfg = await ensureConfigured(false);
    if(!cfg){ pendingData = {}; return; }
    // snapshot + clear queue up front so a save that happens *during*
    // the flush doesn't get dropped
    const toPush = pendingData;
    pendingData = {};
    try{
      const all = await fetchAll(cfg);
      Object.keys(toPush).forEach(k => { all[k] = toPush[k]; });
      await pushAll(cfg, all, { keepalive });
      setBadge('☁️ Synced ' + new Date().toLocaleTimeString());
    }catch(e){
      console.warn('[ghSync] flush failed', e);
      setBadge('☁️ Sync ERROR — check token');
      // put it back so the next flush attempt retries it
      pendingData = Object.assign({}, toPush, pendingData);
    }
  }

  // Force a flush the moment the tab is hidden/backgrounded/closed —
  // this is what actually fixes "kabhi kaam karta hai kabhi nahi",
  // since the old fixed 300ms timer was getting cancelled by navigation.
  document.addEventListener('visibilitychange', ()=>{
    if(document.visibilityState === 'hidden'){
      clearTimeout(debounceTimer);
      flushPending(true);
    }
  });
  window.addEventListener('pagehide', ()=>{
    clearTimeout(debounceTimer);
    flushPending(true);
  });

  window.ghSync = {
    // 'connected' | 'not-setup'
    status(){ return getCfg() ? 'connected' : 'not-setup'; },

    // Opens the setup prompts (call from a button click)
    setup(){ return ensureConfigured(true); },

    disconnect(){ localStorage.removeItem(CFG_KEY); setBadge('☁️ Sync off'); },

    // Fetch every subject's records from the shared gist at once (used by main.html hub)
    async pullEverything(){
      const cfg = await ensureConfigured(false);
      if(!cfg) return null;
      try{
        const all = await fetchAll(cfg);
        setBadge('☁️ Synced ' + new Date().toLocaleTimeString());
        return all;
      }catch(e){ console.warn('[ghSync] pullEverything failed', e); return null; }
    },

    // Pull just one subject's records, merged into local storage by the caller
    async pull(storageKey){
      const cfg = await ensureConfigured(false);
      if(!cfg) return null;
      try{
        const all = await fetchAll(cfg);
        setBadge('☁️ Synced ' + new Date().toLocaleTimeString());
        return all[storageKey] || null;
      }catch(e){ console.warn('[ghSync] pull failed', e); return null; }
    },

    // Queue a push of one subject's records. Batches rapid edits (600ms)
    // but ALSO force-flushes immediately if the tab is hidden/closed
    // before the timer fires, so nothing gets silently lost.
    push(storageKey, records){
      pendingData[storageKey] = records;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(()=>flushPending(false), 600);
    },

    // Manually force any queued changes to push right now (optional,
    // exposed in case a page wants a "sync now" button).
    flushNow(){
      clearTimeout(debounceTimer);
      return flushPending(false);
    }
  };

  // Reflect current status on page load if a badge element exists
  document.addEventListener('DOMContentLoaded', ()=>{
    setBadge(getCfg() ? '☁️ Sync connected' : '☁️ Sync off');
  });
})();
