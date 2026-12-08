const bopIntelligence = (() => {
    const available = game => ['active','paused','finished'].includes(game?.status)
        && game.players.some(player=>player.user_id && player.alive);
    const url = game => '/game/'+game._id+'/intelligence';
    async function read(game) {
        const response = await fetch(url(game),{cache:'no-store'});
        if (!response.ok) throw new Error(await response.text());
        return response.json();
    }

    // Only values supplied by a field edit enter this store. Scenario state never enters a write.
    function book(currentGame,changed) {
        const entries = new Map();
        let loaded = false;
        let loading;
        const entry = target => {
            if (!entries.has(target)) entries.set(target,{edits:new Map()});
            return entries.get(target);
        };
        function update(data) {
            const records = new Map(data.records.map(record=>[record.target,record]));
            for (const id of new Set([...entries.keys(),...records.keys()])) {
                const state = entry(id);
                const record=records.get(id);
                if (!state.promise && !state.edits.size && (record?.version ?? 0)>=(state.record?.version ?? 0)) state.record=record;
            }
            loaded = true;
            return data;
        }

        async function load() {
            if (!available(currentGame())) return;
            if (!loading) loading = read(currentGame()).then(update).finally(()=>{loading=undefined;});
            return loading;
        }

        function flush(target) {
            const state = entry(target);
            clearTimeout(state.timer);
            if (state.promise || !state.edits.size) return state.promise;
            const edits = state.edits;
            state.edits = new Map();
            state.sent = edits;
            const values = {...state.record?.values};
            for (const [field,value] of edits) {
                if (value===null) delete values[field];
                else values[field] = value;
            }
            state.promise = (async()=>{
                try {
                    if (!available(currentGame())) throw new Error('Intelligence unavailable.');
                    const response = await sessionRequest(url(currentGame())+'/'+target,{method:'PUT',
                        headers:{'Content-Type':'application/json'},
                        body:JSON.stringify({version:state.record?.version ?? 0,values})});
                    if (!response.ok) throw new Error(await response.text());
                    state.record = await response.json();
                    state.status = 'Saved';
                    state.error = '';
                } catch (error) {
                    state.status = 'Save failed';
                    state.error = error.message;
                    state.edits.clear();
                    try {
                        const latest = await read(currentGame());
                        state.record = latest.records.find(record=>record.target===target);
                        state.blocked = false;
                    } catch { state.blocked = true; }
                } finally {
                    state.sent = undefined;
                    state.promise = undefined;
                    if (state.edits.size) schedule(target,state);
                    changed(target);
                }
            })();
            changed(target);
            return state.promise;
        }

        function schedule(target,state) {
            clearTimeout(state.timer);
            state.status = 'Saving';
            state.timer = setTimeout(()=>flush(target),450);
        }

        function edit(target,field,value) {
            const state = entry(target);
            if (state.blocked) {
                load().then(()=>{
                    state.blocked = false;
                    changed(target);
                }).catch(()=>{});
                return;
            }
            state.edits.set(field,value);
            schedule(target,state);
            changed(target);
        }

        function invalidate(target,field) {
            const state = entry(target);
            state.edits.delete(field);
            if (!state.edits.size && !state.promise && state.status==='Saving') state.status = '';
            changed(target);
        }

        async function settle() {
            for (const [target,state] of entries) {
                while (state.edits.size || state.promise) await flush(target);
            }
        }

        return {entry,load,edit,invalidate,settle,ready:()=>loaded,
            pending:()=>[...entries.values()].some(state=>state.edits.size || state.promise)};
    }
    return {available,book};
})();
