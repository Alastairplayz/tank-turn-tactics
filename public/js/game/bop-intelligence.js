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

    const element = id => document.getElementById('intel-live-'+id);
    const picker = element('player');
    const editor = element('editor');
    const summary = editor.querySelector('summary');
    const form = element('form');
    const editors = element('fields');
    const status = element('status');
    const feedback = element('feedback');
    const save = element('save');
    const cancel = element('cancel');
    const records = new Map();
    const drafts = new Map();
    let game, editing, loaded = false, saving = false, refreshSequence = 0;

    function updateControls() {
        picker.disabled = saving || !loaded;
        summary.setAttribute('aria-disabled',String(!editing));
        save.disabled = saving || !drafts.has(editing?.target);
        cancel.disabled = saving;
        editors.inert = saving;
        const count = drafts.size;
        element('drafts').textContent = count ? count+' unsaved '+(count===1 ? 'draft' : 'drafts')+'.' : '';
    }

    function updatePlayers() {
        const target = picker.value;
        const placeholder = new Option('Select player','',true,true);
        placeholder.disabled = true;
        const players = loaded ? game.players : [];
        picker.replaceChildren(placeholder,...players.map(player=>new Option(player.name,player._id)));
        if (players.some(player=>player._id===target)) picker.value = target;
        if (picker.value!==target) renderEditor();
        updateControls();
    }

    function recordValues(record) {
        return Object.fromEntries(fields.map(field=>{
            const saved = record?.values[field];
            return [field,{
                kind:saved?.kind ?? '',
                min:String(saved?.value ?? saved?.min ?? ''),
                max:String(saved?.max ?? '')
            }];
        }));
    }

    function fieldEditor(field,value,last) {
        const row = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = labels[field]+(last ? ' · updated round '+last.round : '');
        if (last) legend.title = new Date(last.updatedAt).toLocaleString();
        const type = document.createElement('select');
        type.name = field;
        type.setAttribute('aria-label',labels[field]+' estimate type');
        for (const [value,label] of [['','No saved estimate'],['exact','Exact'],['interval','Interval'],['unknown','Unknown']]) {
            type.add(new Option(label,value));
        }
        type.value = value.kind;
        const inputs = [['Min','Value',value.min],['Max','Maximum',value.max]].map(([suffix,label,raw])=>{
            const wrapper = document.createElement('label');
            const caption = document.createTextNode(label+' ');
            const input = document.createElement('input');
            input.type = 'number';
            input.inputMode = 'numeric';
            input.step = '1';
            input.min = '0';
            input.name = field+suffix;
            input.setAttribute('aria-label',labels[field]+' '+label.toLowerCase());
            input.value = raw;
            wrapper.append(caption,input);
            return {caption,input,wrapper};
        });
        function toggle() {
            inputs.forEach(({input,wrapper},index)=>{
                wrapper.hidden = type.value!=='interval' && !(index===0 && type.value==='exact');
                input.disabled = wrapper.hidden;
                input.required = !wrapper.hidden;
            });
            const label = type.value==='interval' ? 'Minimum' : 'Value';
            inputs[0].caption.data = label+' ';
            inputs[0].input.setAttribute('aria-label',labels[field]+' '+label.toLowerCase());
        }
        type.onchange = toggle;
        toggle();
        row.append(legend,type,...inputs.map(({wrapper})=>wrapper));
        return row;
    }

    function renderEditor() {
        feedback.textContent = '';
        const target = picker.value;
        const draft = drafts.get(target);
        const record = draft ? draft.record : records.get(target);
        editing = target ? {target,record} : undefined;
        if (!target) {
            editors.replaceChildren();
            editor.open = false;
        } else {
            const values = draft?.values ?? recordValues(record);
            editors.replaceChildren(...fields.map(field=>fieldEditor(field,values[field],record?.fieldUpdates?.[field])));
            if (draft && draft.record?.version!==records.get(target)?.version) {
                feedback.textContent = 'Saved estimates changed in another session. Cancel this draft to see the latest values.';
            }
        }
        updateControls();
    }

    async function refresh() {
        if (!available(game)) return;
        const id = ++refreshSequence;
        if (!loaded) status.textContent = 'Loading saved intelligence…';
        try {
            const data = await read(game);
            if (id!==refreshSequence || !available(game)) return;
            const previousVersion = records.get(picker.value)?.version;
            records.clear();
            data.records.forEach(record=>records.set(record.target,record));
            loaded = true;
            status.textContent = '';
            updatePlayers();
            if (editing && previousVersion!==records.get(editing.target)?.version && !drafts.has(editing.target)) renderEditor();
        } catch (error) {
            if (id===refreshSequence) status.textContent = error.message;
        }
    }

    function captureDraft() {
        if (!editing || saving) return;
        const {target,record} = editing;
        const values = Object.fromEntries(fields.map(field=>{
            const kind = form.elements.namedItem(field).value;
            return [field,{
                kind,
                min:kind==='exact' || kind==='interval' ? form.elements.namedItem(field+'Min').value : '',
                max:kind==='interval' ? form.elements.namedItem(field+'Max').value : ''
            }];
        }));
        if (JSON.stringify(values)===JSON.stringify(recordValues(record))) drafts.delete(target);
        else drafts.set(target,{record,values});
        updateControls();
    }

    picker.onchange = () => {
        status.textContent = '';
        renderEditor();
    };
    summary.onclick = event => { if (!editing) event.preventDefault(); };
    form.oninput = captureDraft;

    form.onsubmit = async event => {
        event.preventDefault();
        const target = editing?.target;
        const draft = drafts.get(target);
        if (!draft || saving || !available(game)) return;
        const values = {};
        for (const [field,{kind,min,max}] of Object.entries(draft.values)) {
            if (!kind) continue;
            const first = min==='' ? NaN : Number(min);
            const input = kind==='exact' ? {kind,value:first}
                : kind==='interval' ? {kind,min:first,max:max==='' ? NaN : Number(max)} : {kind};
            try { values[field] = bopEstimates.normalize(input,field,game.settings,true); }
            catch (error) {
                feedback.textContent = error.message;
                form.elements.namedItem(field).focus();
                return;
            }
        }
        saving = true;
        updateControls();
        feedback.textContent = 'Saving…';
        try {
            const response = await sessionRequest(url(game)+'/'+target,{method:'PUT',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({version:draft.record?.version ?? 0,values})});
            if (!available(game)) return;
            if (response.status===409) {
                await refresh();
                feedback.textContent = 'Saved estimates changed in another session. Cancel this draft to see the latest values.';
                return;
            }
            if (!response.ok) throw new Error(await response.text());
            const saved = await response.json();
            if (!available(game)) return;
            refreshSequence++;
            records.set(target,saved);
            drafts.delete(target);
            renderEditor();
            status.textContent = 'Intelligence saved.';
        } catch (error) { feedback.textContent = error.message; }
        finally { saving = false; updateControls(); }
    };

    cancel.onclick = () => {
        drafts.delete(editing?.target);
        renderEditor();
        editor.open = false;
        summary.focus();
    };

    document.addEventListener('bop-live',event=>{
        const previous = game;
        game = event.detail;
        if (!available(game)) {
            if (!loaded) return;
            refreshSequence++;
            loaded = false;
            records.clear();
            drafts.clear();
            status.textContent = '';
            updatePlayers();
        } else if (loaded && (previous?.players.length!==game.players.length || game.players.some((player,index)=>{
            const prior = previous?.players[index];
            return player._id!==prior?._id || player.name!==prior.name;
        }))) updatePlayers();
    });

    window.addEventListener('beforeunload',event=>{
        if (drafts.size) {
            event.preventDefault();
            event.returnValue = '';
        }
    });

    return {available,read,refresh};
})();
