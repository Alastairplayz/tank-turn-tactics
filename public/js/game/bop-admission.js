(() => {
    const e = id => document.getElementById(id);
    const panel = e('lobby-admission');
    if (!panel) return;
    const url = panel.dataset.url;
    const status = e('admission-feedback');
    let current;
    function button(text,callback) {
        const node = document.createElement('button');
        node.type = 'button';
        node.textContent = text;
        node.onclick = callback;
        return node;
    }
    async function update(input) {
        if (!current) return;
        const reason = input.action==='accept' ? undefined : window.prompt('Reason for this roster or admission change');
        if (input.action!=='accept' && (!reason?.trim() || !window.confirm('Confirm this lobby change?'))) return;
        try {
            const response = await sessionRequest(url,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({...input,reason,confirm:true,revision:current.revision})});
            if (!response.ok) throw new Error(await response.text());
            await load();
            status.textContent = 'Lobby updated.';
        } catch (error) { status.textContent = error.message; }
    }
    async function load() {
        const response = await fetch(url);
        if (!response.ok) throw new Error(await response.text());
        current = await response.json();
        e('admission-policy').value = current.admission.policy;
        const rows = e('admission-rows');
        rows.replaceChildren();
        const add = (label,actions,target) => {
            const row = document.createElement('p');
            row.textContent = label + ' ';
            row.append(...actions.map(([action,text])=>button(text,()=>update({action,target}))));
            rows.append(row);
        };
        for (const item of current.admission.pending) add(item.name+' · pending',[['accept','Accept'],['deny','Deny']],item.user);
        for (const item of current.roster) add(item.name,[['remove','Remove and block rejoin']],item.user);
        for (const id of current.admission.blocked) add('Blocked account '+id,[['allow','Restore admission']],id);
    }
    const refresh = () => load().catch(error=>{status.textContent=error.message;});
    e('admission-refresh').onclick = refresh;
    e('admission-save').onclick = () => update({action:'policy',policy:e('admission-policy').value});
    refresh();
})();
