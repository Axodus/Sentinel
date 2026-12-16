"""Port the existing table to the V3 dashboard projection."""
def adapt(text):
    def once(a,b):
        nonlocal text
        if text.count(a)!=1: raise ValueError('UI_CONTEXT_DRIFT')
        text=text.replace(a,b)
    once('fetch(`/api/state?profile=', 'fetch(`/api/v3-dashboard?profile=')
    once("displayState === 'EXCLUDED' || displayState === 'SUSPENDED'", "displayState === 'EXCLUDED' || displayState === 'SUSPENDED'")
    once("displayState === 'ELIGIBLE' ? 'eligible' : displayState === 'WATCH' ? 'watch' : 'stale'",
         "displayState === 'ELIGIBLE' ? 'eligible' : ['WATCH','WATCHING'].includes(displayState) ? 'watch' : 'stale'")
    once('    async function getState()', '''    const loadData = document.createElement('button');
    loadData.type='button'; loadData.textContent='Load Data'; refresh.before(loadData);
    const progress=document.createElement('progress'); progress.setAttribute('aria-label','Initial history load');
    loadData.append(progress);
    async function loadingState() {
      const response=await fetch('/api/v3-loading?profile=M30');
      const data=await response.json();
      if(!response.ok||data.status!=='CURRENT'){progress.removeAttribute('value');return;}
      progress.max=data.initial.supported || 1; progress.value=data.initial.loaded;
      progress.setAttribute('aria-valuetext',data.initial.loaded+' of '+data.initial.supported+' pairs');
    }
    loadData.addEventListener('click',async()=>{
      try {
        const r=await fetch('/api/v3-loading?profile=M30',{method:'POST',headers:{
          'content-type':'application/json','x-sentinel-csrf':document.querySelector('meta[name="sentinel-csrf-token"]').content}});
        if(!r.ok)throw Error('Load unavailable');
        const d=await r.json(); notice.textContent='Load Data · '+d.status; await loadingState();
      }catch{notice.textContent='Load Data unavailable';}
    });
    void loadingState().catch(()=>progress.removeAttribute('value'));
    setInterval(()=>void loadingState().catch(()=>progress.removeAttribute('value')),1000);
    const events=new EventSource('/api/events');
    events.addEventListener('sentinel-close',()=>void getState().catch(()=>{}));
    async function getState()''')
    once("render(data.state); await getCompass()", "render(data.state ?? data.result); await getCompass()")
    return text
