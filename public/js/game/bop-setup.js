(() => {
    const e = id => document.getElementById(id);
    const data = JSON.parse(e('setup-data').textContent);
    let game = data.game;
    const creating = !game;
    const config = data.config;
    const fields = [...document.querySelectorAll('[data-rule]')];
    const schedule = sessionForm('setup-session');
    const dailyConfig = () => ({mode:e('setup-daily-mode').value,apTime:e('setup-daily-time').value,schedule:schedule.read()});
    function fillClock(game) {
        e('setup-clock').value=game.clockMode;
        e('setup-daily-mode').value=game.daily?.mode || 'always';
        e('setup-daily-time').value=game.daily?.apTime || '19:00';
        schedule.fill(game.daily?.schedule || game.sessionSchedule);
    }
    const button = e('lobby-save');
    const text = (id,value) => { if (e(id)) e(id).textContent = value; };
    const mapData = template => ({ size:{width:template.width,height:template.height},terrainRows:template.terrainRows,
        factories:(template.resourceSites || []).map(site => ({...site,operational:true})),forts:[],loot:[],players:[] });
    let baseline = game ? { ...game.settings } : { ...config.defaults };
    let map = game || mapData(data.map);
    let mapPatch;
    const presetSelect = e('setup-map-preset');
    const planned = document.createElement('input');
    const presets = config.presets || [];
    if (presetSelect) {
        for (const item of presets) presetSelect.add(new Option(item.name + ' · ' + item.template.width + '×' + item.template.height + ' · ' + item.min + '–' + item.max, item.id));
        presetSelect.value = game?.mapPreset || (creating ? 'riverlands-c' : '');
        if (creating) {
            planned.type = 'number';
            planned.min = 2;
            const label = document.createElement('label');
            label.append('Planned participants (optional) ', planned);
            presetSelect.parentElement.after(label);
            planned.oninput = () => renderMap();
        }
    }
    let presetPatch;
    let dirty = false;
    let editRevision = game?.revision;
    let selected;
    let busy = false;
    const clock = () => e('setup-clock')?.value || game?.clockMode || 'timed';
    const mode = () => creating ? e('setup-mode').value : e('lobby-custom')?.checked ? 'custom' : game.mode;
    const editable = () => creating || data.editable;
    const browse = () => mode() !== 'standard';
    const unit = () => e('setup-unit')?.value;
    const factor = name => ({ minutes:1,hours:60,days:1440 })[name] || 1;
    let previousUnit = 'minutes';
    function setDuration(minutes, preferred) {
        const input = e('rule-roundInterval');
        if (!unit()) { input.value = minutes; return; }
        const choice = preferred || (minutes % 60 === 0 ? 'hours' : 'minutes');
        e('setup-unit').value = choice;
        previousUnit = choice;
        input.min = 1;
        input.max = Math.floor(config.limits.roundInterval.max / factor(choice));
        input.value = minutes / factor(choice);
    }
    function setFields(values) {
        fields.forEach(field => {
            const key = field.dataset.rule;
            if (key === 'roundInterval') return setDuration(values[key]);
            field.value = values[key] ?? (key === 'factoryCollectionRange' ? 1 : key === 'upgradeCostStep' ? 0 : config.defaults[key]);
        });
    }
    function mark() { if (!dirty) editRevision = game?.revision; dirty = true; review(); }
    function collect() {
        const settings = {};
        let duration;
        let invalid;
        const all = {};
        for (const field of fields) {
            const key = field.dataset.rule;
            const value = field.valueAsNumber;
            const actual = key === 'roundInterval' ? value * factor(unit()) : value;
            const { min,max } = config.limits[key];
            const error = !Number.isSafeInteger(value) || actual < min || actual > max ? 'Enter a whole value between ' + min + ' and ' + max + (key === 'roundInterval' && unit() ? ' minutes' : '') + '.' : '';
            document.querySelector('[data-rule-error="' + key + '"]').textContent = error;
            if (error && !invalid) invalid = field;
            all[key] = actual;
            const before = baseline[key] ?? (['upgradeCostStep', 'startingWood', 'startingMetal'].includes(key) ? 0 : key === 'factoryCollectionRange' ? 1 : undefined);
            if (before === actual) continue;
            if (key === 'roundInterval' && unit()) duration = { value,unit:unit() };
            else settings[key] = value;
        }
        for (const [start,cap] of [['startingHp','maxHp'],['baseRange','maxRange']]) if (all[start] > all[cap]) {
            document.querySelector('[data-rule-error="' + start + '"]').textContent = 'Starting value exceeds its maximum.';
            invalid ||= e('rule-' + start);
        }
        return { settings,duration,invalid,all };
    }
    function review() {
        const { settings,duration,all } = collect();
        e('setup-daily').hidden = clock() !== 'daily';
        schedule.show(['session','daily'].includes(clock()),clock() === 'session');
        const interval = e('rule-roundInterval');
        if (interval) interval.closest('.setup-field').hidden = clock() === 'daily';
        const startingAp = e('rule-startingAp');
        if (startingAp) startingAp.closest('.setup-field').hidden = clock() === 'daily';
        const label = all.roundInterval + (unit() || config.minuteMode ? ' min' : ' h');
        const diff = [...Object.entries(settings).map(([key,value]) => key + ' ' + (baseline[key] ?? '—') + ' → ' + value)];
        if (duration) diff.push('round duration → ' + label);
        if (mapPatch) diff.push('custom map');
        if (presetPatch) diff.push('battlefield → ' + presets.find(item => item.id === presetPatch).name);
        if (game && clock() !== game.clockMode) diff.push('clock → ' + clock());
        const changedOnServer = game && dirty ? Object.entries(game.settings).filter(([key,value]) => baseline[key] !== value)
            .map(([key,value]) => key + ' ' + value) : [];
        const valid = Number.isInteger(all.baseRange) && Number.isInteger(all.maxRange) && all.maxRange <= 100;
        text('upgrade-ladder', valid ? 'Upgrade prices: ' + Array.from({ length:Math.max(0,Math.min(all.maxRange-all.baseRange,12)) },(_,i) => {
            const range = all.baseRange+i;
            return range + '→' + (range+1) + ': ' + bopRules.upgradePrice(all,range) + ' AP';
        }).join(' · ') : '');
        text('setup-review', (clock() === 'daily' ? 'Daily campaign clock' : clock() === 'manual' ? 'Manual clock' : clock() === 'session' ? 'Scheduled sessions · ' + label + ' per round' : 'Timed · ' + label)
            + (clock() === 'daily' ? ' · ' + all.apIncome + ' AP at first opening and each daily boundary' : ' · ' + all.startingAp + ' AP initially, ' + all.apIncome + ' AP per round') + ' · Starting wood ' + all.startingWood + ' · Starting metal ' + all.startingMetal + ' · HP ' + all.startingHp + '/' + all.maxHp
            + (config.economyVersion ? ' · Owned factories +' + all.production + '/round · Neutral allowance ' + all.neutralAllowance + ' each within ' + all.factoryCollectionRange + ' tiles' : '')
            + ' · Range ' + all.baseRange + '→' + all.maxRange + ' · ' + map.size.width + '×' + map.size.height
            + (game ? ' · Rules v' + game.settingsVersion : '')
            + (diff.length && editable() ? ' · Unsaved: ' + diff.join(', ') : '')
            + (changedOnServer.length ? ' · Rules changed while editing: ' + changedOnServer.join(', ') : ''));
        if (e('startGame')) e('startGame').disabled = busy || dirty || game.players.length < 2;
        if (button) button.disabled = busy || !dirty;
    }
    function renderMap() {
        const board = e('setup-map');
        if (!board) return;
        const factories = new Set(map.factories.map(tileKey));
        const capacity = map.terrainRows.reduce((sum,row,y) => sum + [...row].filter((type,x) =>
            ['.','F'].includes(type) && !factories.has(tileKey({x,y}))).length,0);
        const chosen = presets.find(item => item.id === (presetPatch || (!mapPatch && (game?.mapPreset || (creating ? 'riverlands-c' : '')))));
        const label = mapPatch ? 'Custom map preview' : chosen?.name ?? 'Current map';
        const sandboxCount = creating && mode() === 'sandbox' ? (e('setup-preset').value === 'demonstration' ? 20
            : e('setup-actors').value.split(/\r?\n/).filter(name => name.trim()).length + Number(e('setup-role').value === 'player')) : 0;
        const count = game?.players.length ?? (planned.valueAsNumber || sandboxCount);
        const recommended = count ? presets.find(item => count <= item.max) || presets.at(-1) : presets.find(item => item.id === 'riverlands-c');
        const wood = map.factories.filter(site => site.resource === 'wood').length;
        text('setup-map-advice', (count ? count + ' participants · ' : '') + (recommended ? 'Recommended ' + recommended.name : '')
            + (count > 25 || chosen && count > chosen.max ? ' · High density for the selected map' : '')
            + ' · ' + wood + ' wood / ' + (map.factories.length - wood) + ' metal');
        text('setup-map-count',label + ' · ' + map.size.width + '×' + map.size.height + ' · ' + capacity + ' eligible spawn tiles');
        drawBopMap(board,{ ...map, players:(game?.players || []).map(player => ({...player,alive:Boolean(player.position)})) }, {
            selected,onSelect: data.game?.controller ? tile => { selected=tile; text('lobby-spawn','Selected ' + coordinateLabel(tile));renderMap(); } : undefined
        });
    }
    function previewMap() {
        const raw = e('setup-map-json')?.value.trim();
        try {
            if (!raw) {
                mapPatch = undefined;
                const preset = presets.find(item => item.id === presetPatch);
                map = preset ? mapData(preset.template) : game || mapData(data.map);
            }
            else {
                const next = JSON.parse(raw);
                if (!Number.isInteger(next?.width) || !Number.isInteger(next?.height)
                    || next.width < 2 || next.width > 64 || next.height < 2 || next.height > 64
                    || !Array.isArray(next.terrainRows) || next.terrainRows.length !== next.height
                    || !next.terrainRows.every(row => typeof row === 'string' && row.length === next.width && /^[.FMRB]+$/.test(row))
                    || (next.resourceSites !== undefined && !Array.isArray(next.resourceSites))) throw new Error('Use a valid rectangular map, 2–64 tiles per axis.');
                const used = new Set();
                for (const site of next.resourceSites || []) {
                    if (!Number.isInteger(site?.x) || !Number.isInteger(site?.y) || !['wood','metal'].includes(site.resource)
                        || !['.','F','M'].includes(next.terrainRows[site.y]?.[site.x]) || used.has(tileKey(site))) throw new Error('Factory sites must be unique valid land tiles.');
                    used.add(tileKey(site));
                }
                mapPatch=next; presetPatch=undefined; if (presetSelect) presetSelect.value=''; map=mapData(next);
            }
            selected=null;
            text('setup-map-error','');
            renderMap();
            review();
            return true;
        } catch(error) { text('setup-map-error',error.message); return false; }
    }
    function buttons() {
        const demo = creating && e('setup-preset').value === 'demonstration' && mode() === 'sandbox';
        if (creating) {
            e('demo-scenarios').hidden = !demo;
            e('ordinary-sandbox-actors').hidden = demo;
            e('create-advanced-rules').hidden = demo;
            e('setup-role').disabled = demo;
        }
        if (presetSelect) presetSelect.disabled = demo || !editable();
        if (creating) planned.disabled = demo;
        const clockSelect = e('setup-clock');
        if (creating) clockSelect.disabled = demo;
        clockSelect.querySelector('[value="manual"]').disabled = mode() !== 'sandbox';
        clockSelect.querySelector('[value="session"]').disabled = mode() === 'standard';
        fields.forEach(field => field.disabled = demo || !editable() || !browse());
        for (const id of ['setup-unit','setup-map-json','setup-preview-map']) if (e(id)) e(id).disabled = demo || !editable() || !browse();
        if (e('setup-quick-durations')) e('setup-quick-durations').hidden = !browse();
        if (e('lobby-custom-row')) e('lobby-custom-row').hidden = game.mode !== 'standard';
        if (creating) {
            const sandbox = mode() === 'sandbox';
            e('sandbox-create').hidden = !sandbox;
            e('setup-role').querySelector('[value="controller"]').hidden = !sandbox;
            if (!sandbox && e('setup-role').value === 'controller') e('setup-role').value='player';
            e('setup-player-name').hidden = e('setup-role').value !== 'player';
        }
    }
    function renderRoster() {
        if (!game) return;
        text('lobby-capacity',game.players.length + ' of ' + game.capacity + ' eligible tiles');
        document.querySelector('.participant-count').textContent = game.players.length + ' participants';
        const selector = e('lobby-actor');
        const actorId = selector?.value;
        const rows = game.players.map(player => {
            const row = document.createElement('li');
            row.textContent = player.name + (player.fictional ? ' · fictional' : '') + (player.position ? ' · Spawn ' + coordinateLabel(player.position) : '');
            if (player.portrait) {
                const picture = document.createElement('img');
                picture.src = player.portrait;
                picture.alt = '';
                picture.className = 'lobby-portrait';
                row.prepend(picture);
            }
            if (data.observer && player.canModerateName) {
                const item={id:game._id,name:game.name,status:game.status,actorId:player._id,
                    displayName:player.name,revision:game.revision};
                row.append(campaignModeration.nameButton(item,()=>poll(true)));
                if (player.nameLocked) row.append(campaignModeration.nameButton(item,()=>poll(true),'release'));
            }
            if (player.user_id && player.user_id === game.user_id) {
                const rename = document.createElement('button');
                rename.type='button'; rename.textContent=player.nameLocked ? 'Name locked by an administrator' : 'Rename';
                rename.disabled=Boolean(player.nameLocked);
                rename.onclick = async () => {
                    const name = prompt('Display name',player.name);
                    if (!name?.trim()) return;
                    try { await request('/game/'+game._id+'/rename/'+encodeURIComponent(name),'PATCH',{});await poll(); }
                    catch(error){ text('setup-feedback',error.message); }
                };
                row.append(rename);
            }
            return row;
        });
        e('lobby-roster').replaceChildren(...rows);
        if (selector) {
            selector.replaceChildren(...game.players.map(player => new Option(player.name,player._id)));
            if (game.players.some(player=>player._id===actorId)) selector.value=actorId;
        }
    }
    async function request(url,method,payload) {
        const response=await sessionRequest(url,{method,headers:{'Content-Type':'application/json','X-Setup-Response':'json'},body:JSON.stringify(payload)});
        if (!response.ok) { const error=new Error(await response.text()); error.status=response.status;throw error; }
        return response.status === 204 ? {} : response.json();
    }
    const endpoint = game ? '/game/' + game._id : '/game';
    async function poll(force = false) {
        try {
            const path = game.controller ? endpoint+'/sandbox' : data.observer ? '/admin/games/'+game._id+'/lobby-data' : endpoint;
            const response=await fetch(path);
            if(!response.ok) throw new Error('Could not refresh the lobby.');
            const latest=await response.json();
            if(latest.hasStarted) return location.reload();
            const ownPortrait = value => value.players.find(player=>player.user_id && player.user_id===value.user_id)?.portrait;
            if (ownPortrait(latest)!==ownPortrait(game)) window.dispatchEvent(new Event('bop-self-portrait-refresh'));
            if (!force && latest.revision === game.revision) {
                if (latest.players.some((player,index) => player.portrait !== game.players[index]?.portrait)) {
                    game.players = latest.players;
                    renderRoster();
                }
                return;
            }
            game=latest;
            window.dispatchEvent(new CustomEvent('bop-council-revision',{detail:game.revision}));
            if (!dirty || force) {
                baseline={...game.settings};
                setFields(game.settings);
                fillClock(game);
                if (e('lobby-custom')) e('lobby-custom').checked=false;
                map=game;mapPatch=undefined;presetPatch=undefined;
                if (presetSelect) presetSelect.value=game.mapPreset || '';
                if(e('setup-map-json'))e('setup-map-json').value='';
                editRevision=game.revision;
            }
            buttons();renderRoster();renderMap();review();
        } catch(error){text('setup-feedback',error.message);}
    }
    function enterEdit(field) {
        for (let parent = field.parentElement; parent; parent = parent.parentElement) {
            if (parent.tagName === 'DETAILS') parent.open = true;
        }
        field.focus();
    }
    function submitPayload() {
        if (e('setup-map-json') && !previewMap()) return null;
        const { settings,duration,invalid }=collect();
        if (invalid) { enterEdit(invalid);text('setup-feedback','Correct the highlighted rule.');return null; }
        const mapChoice = presetPatch ? { mapPreset:presetPatch } : {};
        return browse() ? {settings,...(duration?{duration}:{}),...(mapPatch?{map:mapPatch}:mapChoice)} : mapChoice;
    }
    if (presetSelect) presetSelect.onchange = () => {
        const value = presetSelect.value;
        presetPatch = value && value !== game?.mapPreset ? value : undefined;
        if (e('setup-map-json')) e('setup-map-json').value = '';
        previewMap();
        mark();
    };
    fields.forEach(field => field.oninput=mark);
    if(e('setup-unit'))e('setup-unit').onchange=()=>{
        const input=e('rule-roundInterval');
        const minutes=input.valueAsNumber*factor(previousUnit);
        const chosen=unit();
        if(Number.isFinite(minutes) && Number.isInteger(minutes/factor(chosen))) setDuration(minutes,chosen);
        else { previousUnit=chosen;input.max=Math.floor(config.limits.roundInterval.max/factor(chosen));input.value=''; }
        mark();
    };
    if(e('setup-map-json')) e('setup-map-json').oninput=mark;
    if(e('setup-preview-map'))e('setup-preview-map').onclick=()=>{if(previewMap())mark();};
    if(e('setup-clock'))e('setup-clock').onchange=mark;
    schedule.onChange(mark);
    e('setup-daily-mode').onchange = e('setup-daily-time').onchange = mark;
    if(creating) {
        schedule.fill({zone:Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'});
        e('setup-mode').onchange=()=>{
            if(mode()==='sandbox') { e('setup-role').value='controller'; e('setup-clock').value='manual'; }
            else if (mode() === 'standard' || clock() === 'manual') e('setup-clock').value='daily';
            if(!browse()) {setFields(config.defaults);e('setup-map-json').value='';previewMap();}
            buttons();renderMap();review();
        };
        e('setup-role').onchange=()=>{buttons();renderMap();};
        e('setup-actors').oninput=renderMap;
        document.querySelectorAll('[data-duration]').forEach(click=>click.onclick=()=>{setDuration(Number(click.dataset.duration));mark();});
        e('setup-preset').onchange=()=>{
            const preset=e('setup-preset').value;
            if(!preset)return;
            e('setup-mode').value=preset==='quick'?'custom':preset==='demonstration'?'sandbox':preset;
            setFields(config.defaults);
            if(preset==='quick')setDuration(1);
            if (preset === 'demonstration') { presetPatch=undefined; presetSelect.value='riverlands-c'; e('setup-map-json').value = ''; previewMap(); }
            if(preset==='sandbox'||preset==='demonstration'){e('setup-role').value='controller';e('setup-clock').value='manual';}
            else { e('setup-role').value='player'; e('setup-clock').value=preset==='quick'?'timed':'daily'; }
            buttons();renderMap();review();
        };
        if(mode()==='sandbox') {
            e('setup-role').value='controller';
        }
        e('game-setup-form').onsubmit=async event=>{
            event.preventDefault();
            if(busy)return;
            const demo = creating && e('setup-preset').value === 'demonstration' && mode() === 'sandbox';
            const payload=demo ? {} : submitPayload();
            if(!payload)return;
            busy=true;
            event.submitter.disabled=true;
            try{
                const sandbox=mode()==='sandbox';
                const result=await request(endpoint,'POST',{...payload,mode:mode(), name:e('gameName').value, displayName:e('displayName').value,
                    observer:e('setup-role').value==='observer',
                    clockMode:demo ? 'manual' : clock(), ...(demo ? { demonstration: e('demo-scenario').value } : {}), ...(clock() === 'session' && !demo ? { sessionSchedule: schedule.read() } : {}),
                    ...(clock() === 'daily' && !demo ? { dailyConfig:dailyConfig() } : {}),
                    ...(sandbox?{confirmSandbox:e('sandbox-ack').checked,
                    playAsParticipant:!demo && e('setup-role').value==='player',actors:e('setup-actors').value.split(/\r?\n/).map(name=>name.trim()).filter(Boolean)}:{})});
                location.assign(result.url);
            }catch(error){ text('setup-feedback',error.message);busy=false;event.submitter.disabled=false; }
        };
    } else {
        fillClock(game);
        if (e('lobby-terminate')) e('lobby-terminate').onclick = async () => {
            const reason = e('lobby-termination-reason').value.trim();
            if (!reason) { text('setup-feedback', 'Enter a termination reason.'); return; }
            if (busy || !confirm('Terminate “' + game.name + '” before it starts?')) return;
            busy = true;
            try {
                await request('/admin/games/' + game._id + '/control', 'POST',
                    { action:'terminate', reason, confirm:true, revision:game.revision,
                        gameName:window.prompt('Enter the exact game name to confirm.') });
                location.reload();
            } catch (error) { text('setup-feedback', error.message); await poll(); }
            finally { busy = false; }
        };
        if(e('lobby-custom'))e('lobby-custom').onchange=()=>{buttons();mark();};
        if(button)button.onclick=async()=>{
            if(busy)return;
            const payload=submitPayload();
            if(!payload)return;
            busy=true;review();
            try{
                const setup = {...payload,revision:editRevision,
                    ...(game.mode==='standard' && e('lobby-custom')?.checked ? {customize:true} : {}),
                    ...(clock()!==(game.clockMode || 'timed') ? {clockMode:clock()} : {}),
                    ...(clock() === 'session' ? { sessionSchedule: schedule.read() } : {}),
                    ...(clock() === 'daily' ? { dailyConfig:dailyConfig() } : {})};
                if (data.management) {
                    const reason = window.prompt('Reason for this administrative change');
                    if (!reason?.trim()) return;
                    await request('/admin/games/'+game._id+'/control','POST',
                        {action:'setup',setup,revision:editRevision,reason,confirm:true});
                } else await request(endpoint+'/setup','PATCH',setup);
                dirty=false;await poll(true);text('setup-feedback','Lobby settings saved.');
            }catch(error){
                if(error.status===409){await poll();editRevision=game.revision;}
                text('setup-feedback',error.message+(error.status===409?' Review the latest rules and save again if appropriate.':''));
            }finally{busy=false;review();}
        };
        if(e('lobby-defaults'))e('lobby-defaults').onclick=()=>{
            if(game.mode==='standard' && e('lobby-custom'))e('lobby-custom').checked=true;
            setFields(config.defaults);buttons();mark();
        };
        if(e('startGame'))e('startGame').onclick=async()=>{
            if(busy||dirty||!confirm('Start with the displayed saved rules and roster? Setup will lock.'))return;
            busy=true;review();
            try{
                if (data.management) {
                    const reason = window.prompt('Reason for starting the campaign');
                    if (!reason?.trim()) return;
                    await request('/admin/games/'+game._id+'/control','POST',{action:'start',revision:game.revision,reason,confirm:true});
                } else await request(endpoint+'/start','PATCH',{revision:game.revision});
                location.reload();
            }
            catch(error){text('setup-feedback',error.message);await poll();}
            finally{busy=false;review();}
        };
        document.querySelectorAll('[data-roster]').forEach(button=>button.onclick=async()=>{
            if(busy)return;
            const action=button.dataset.roster;
            if(action==='spawn'&&!selected)return text('setup-feedback','Select a map tile first.');
            if(action==='removeActor'&&!confirm('Remove this fictional actor from the lobby?'))return;
            try{
                await request(endpoint+'/sandbox/control','POST',{action:action==='random'?'spawn':action,revision:game.revision,
                    target:e('lobby-actor').value,name:e('lobby-actor-name').value,tile:action==='random'?null:selected,
                    confirm:true,reason:'Sandbox roster setup'});
                await poll();text('setup-feedback','Sandbox roster updated.');
            }catch(error){text('setup-feedback',error.message);await poll();}
        });
        renderRoster();
        window.addEventListener('bop-portrait-change',() => poll());
        setInterval(()=>{if(!busy)poll();},3000);
        window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
    }
    setFields(baseline);buttons();renderMap();review();
})();
