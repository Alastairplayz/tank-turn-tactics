const bopIntelligence = (() => {
    const labels = {hp:'HP',ap:'AP',range:'Base attack range',wood:'Wood',metal:'Metal'};
    const fields = Object.keys(labels);
    const available = game => ['active','paused','finished'].includes(game?.status)
        && game.players.some(player=>player.user_id && player.alive);
    const url = game => '/game/'+game._id+'/intelligence';
    async function read(game) {
        const response = await fetch(url(game),{cache:'no-store'});
        if (!response.ok) throw new Error(await response.text());
        return response.json();
    }

    const pane = document.querySelector('[data-live-pane="intelligence"]');
    const roster = document.getElementById('intel-live-roster');
    const status = document.getElementById('intel-live-status');
    const dialog = document.getElementById('intel-live-dialog');
    const form = dialog.querySelector('form');
    const editors = document.getElementById('intel-live-fields');
    const feedback = document.getElementById('intel-live-feedback');
    let game, selection, loaded, refreshSequence = 0;
    const records = new Map();

    function describe(value) {
        if (value.kind==='exact') return String(value.value);
        if (value.kind==='interval') return value.min+'–'+value.max;
        return 'unknown';
    }

    function draw() {
        const focused = roster.contains(document.activeElement) && document.activeElement.dataset.target;
        roster.replaceChildren();
        if (!loaded || !available(game)) return;
        for (const player of game.players) {
            const item = document.createElement('li');
            const button = document.createElement('button');
            const portrait = document.createElement('span');
            portrait.className='intel-live-portrait';
            portrait.textContent=player.name.trim()[0]?.toUpperCase() || '?';
            if (player.portrait) {
                const image = document.createElement('img');
                image.src=player.portrait;
                image.alt='';
                image.onerror=()=>image.remove();
                portrait.append(image);
            }
            const info = document.createElement('span');
            const name = document.createElement('strong');
            name.textContent=player.name;
            const record = records.get(player._id);
            const summary = document.createElement('small');
            summary.textContent=fields.filter(field=>Object.hasOwn(record?.values || {},field))
                .map(field=>labels[field]+' '+describe(record.values[field])).join(' · ') || 'No saved estimates';
            const round = document.createElement('small');
            round.textContent=record ? 'Updated round '+record.round : 'Never updated';
            info.append(name,summary,round);
            button.type='button';
            button.dataset.target=player._id;
            button.append(portrait,info);
            button.onclick=()=>edit(player);
            item.append(button);
            roster.append(item);
            if (focused===player._id) button.focus();
        }
    }

    async function refresh() {
        if (!available(game)) return;
        const id=++refreshSequence;
        status.textContent='Loading saved intelligence…';
        try {
            const data=await read(game);
            if (id!==refreshSequence || !available(game)) return;
            records.clear();
            data.records.forEach(record=>records.set(record.target,record));
            loaded=true;
            status.textContent='';
            draw();
        } catch (error) {
            if (id===refreshSequence) status.textContent=error.message;
        }
    }

    function edit(player) {
        const record=records.get(player._id);
        selection={target:player._id,version:record?.version ?? 0};
        document.getElementById('intel-live-target').textContent='Intelligence for '+player.name;
        feedback.textContent='';
        editors.replaceChildren();
        for (const field of fields) {
            const row=document.createElement('fieldset');
            const legend=document.createElement('legend');
            const last=record?.fieldUpdates?.[field];
            legend.textContent=labels[field]+(last ? ' · updated round '+last.round : '');
            if (last) legend.title=new Date(last.updatedAt).toLocaleString();
            const type=document.createElement('select');
            type.name=field;
            type.setAttribute('aria-label',labels[field]+' estimate type');
            for (const [value,label] of [['','No saved estimate'],['exact','Exact'],['interval','Interval'],['unknown','Unknown']]) {
                type.add(new Option(label,value));
            }
            const saved=record?.values[field];
            type.value=saved?.kind || '';
            const inputs=['Value or minimum','Maximum'].map((label,index)=>{
                const wrapper=document.createElement('label');
                wrapper.textContent=label+' ';
                const input=document.createElement('input');
                input.type='number';
                input.inputMode='numeric';
                input.step='1';
                input.min='0';
                input.name=field+(index===0 ? 'Min' : 'Max');
                input.setAttribute('aria-label',labels[field]+' '+label.toLowerCase());
                input.value=(index===0 ? saved?.value ?? saved?.min : saved?.max) ?? '';
                wrapper.append(input);
                return {input,wrapper};
            });
            function toggle() {
                inputs.forEach(({input,wrapper},index)=>{
                    wrapper.hidden=type.value!=='interval' && !(index===0 && type.value==='exact');
                    input.disabled=wrapper.hidden;
                    input.required=!wrapper.hidden;
                });
            }
            type.onchange=toggle;
            toggle();
            row.append(legend,type,...inputs.map(entry=>entry.wrapper));
            editors.append(row);
        }
        dialog.showModal();
    }

    form.onsubmit=async event=>{
        event.preventDefault();
        const current=selection;
        const values={};
        for (const field of fields) {
            const control=suffix=>form.elements.namedItem(field+suffix);
            const kind=control('').value;
            if (!kind) continue;
            const min=control('Min').valueAsNumber;
            const input=kind==='exact' ? {kind,value:min} : kind==='interval' ? {kind,min,max:control('Max').valueAsNumber} : {kind};
            try { values[field]=bopEstimates.normalize(input,field,game.settings,true); }
            catch (error) { feedback.textContent=error.message; control('').focus(); return; }
        }
        const save=document.getElementById('intel-live-save');
        save.disabled=true;
        feedback.textContent='Saving…';
        try {
            const response=await sessionRequest(url(game)+'/'+current.target,{method:'PUT',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({version:current.version,values})});
            if (!response.ok) {
                if (response.status===409) await refresh();
                throw new Error(await response.text());
            }
            const saved=await response.json();
            if (!available(game)) return;
            refreshSequence++;
            records.set(saved.target,saved);
            if (selection===current && dialog.open) dialog.close();
            status.textContent='Intelligence saved.';
            draw();
        } catch (error) { if (selection===current) feedback.textContent=error.message; }
        finally { save.disabled=false; }
    };
    document.getElementById('intel-live-cancel').onclick=()=>dialog.close();
    document.addEventListener('bop-live',event=>{
        const before=game;
        game=event.detail;
        if (!available(game)) {
            refreshSequence++;
            loaded=false;
            records.clear();
            roster.replaceChildren();
            if (dialog.open) dialog.close();
        } else if (!pane.hidden && (before?.players.length!==game.players.length || game.players.some((player,index)=>{
            const prior=before?.players[index];
            return player._id!==prior?._id || player.name!==prior.name || player.portrait!==prior.portrait;
        }))) draw();
    });
    return {available,read,refresh};
})();
