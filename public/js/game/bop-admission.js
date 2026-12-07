(() => {
    const e = id => document.getElementById(id);
    const hotjoin = e('hotjoin-panel');
    const panel = e('lobby-admission') || hotjoin;
    if (!panel) return;
    const url = panel.dataset.url;
    const status = e('admission-feedback');
    let current;
    let busy = false;
    function button(text,callback) {
        const node = document.createElement('button');
        node.type = 'button';
        node.textContent = text;
        node.onclick = callback;
        return node;
    }
    async function update(input) {
        if (!current || busy) return;
        const late = input.action.startsWith('hotjoin');
        const feedback = late ? e('hotjoin-feedback') : status;
        const reason = late || input.action==='accept' ? undefined : window.prompt('Reason for this roster or admission change');
        if (!late && input.action!=='accept' && (!reason?.trim() || !window.confirm('Confirm this lobby change?'))) return;
        busy = true;
        try {
            const response = await sessionRequest(url,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify(late ? {...input,revision:current.revision,version:current.hotjoin.version}
                    : {...input,reason,confirm:true,revision:current.revision})});
            if (!response.ok) throw new Error(await response.text());
            await load();
            feedback.textContent = late ? 'Late entry updated.' : 'Lobby updated.';
        } catch (error) {
            feedback.textContent = error.message;
            await load().catch(()=>{});
        } finally { busy = false; }
    }
    async function load() {
        const response = await fetch(url);
        if (!response.ok) throw new Error(await response.text());
        current = await response.json();
        if (hotjoin) {
            const {supported,enabled,mayApprove,reason,nextOpeningHint,entries} = current.hotjoin;
            e('hotjoin-status').textContent = supported ? (enabled ? '· Enabled' : '· Disabled') : '· Unavailable';
            e('hotjoin-help').textContent = reason || nextOpeningHint || 'Approved players deploy at a later gameplay opening. Early entry within the first three sessions is recommended.';
            const toggle = e('hotjoin-toggle');
            toggle.hidden = !supported;
            toggle.textContent = enabled ? 'Disable hotjoining' : 'Enable hotjoining';
            toggle.onclick = () => update({action:'hotjoinToggle',enabled:!enabled});
            e('hotjoin-entries').replaceChildren(...entries.map(entry=>{
                const row = document.createElement('p');
                row.textContent = entry.name + ' · ' + entry.status + (!enabled ? ' · suspended' : '')
                    + (entry.note ? ' · '+entry.note : '') + ' ';
                if (mayApprove && entry.status === 'requested') row.append(button('Approve',()=>update({action:'hotjoinApprove',id:entry.id})));
                row.append(button('Deny',()=>update({action:'hotjoinDeny',id:entry.id})));
                return row;
            }));
        }
        if (!current.admission || !e('admission-policy')) return;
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
    const refresh = () => load().catch(error=>{(status || e('hotjoin-feedback')).textContent=error.message;});
    if (e('admission-refresh')) e('admission-refresh').onclick = refresh;
    if (e('admission-save')) e('admission-save').onclick = () => update({action:'policy',policy:e('admission-policy').value});
    if (hotjoin) {
        e('hotjoin-refresh').onclick = refresh;
        hotjoin.addEventListener('toggle',()=>{ if (hotjoin.open) refresh(); });
    }
    if (e('lobby-admission')) refresh();
})();
