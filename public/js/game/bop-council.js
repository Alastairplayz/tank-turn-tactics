function politicalWorkspace({ councilPanel, victoryPanel, getGame, getActor, endpoint, controller, refresh }) {
    const { councilBills, effectiveSettings, effectiveAttackRange } = bopRules;
    const drafts = new Map();
    const library = document.getElementById('law-library');
    const catalog = document.getElementById('law-catalogue');
    const compose = document.getElementById('law-compose');
    const filter = document.getElementById('law-search');
    const tier = document.getElementById('law-type');
    const liveLaw = document.getElementById('live-law');
    let proposing = false;
    let libraryActor;
    let lawSignature;
    let sandbox;
    let pendingRequest;
    let submitting = false;
    const signatures = new Map();
    const nodes = panel => [panel.querySelector('[data-council-content]'), panel.querySelector('[data-council-status]')];
    const make = (tag, text) => {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = text;
        return element;
    };
    const add = (parent, tag, text) => parent.appendChild(make(tag,text));
    const heading = (parent,text) => add(parent,'h3',text);
    const name = id => getGame().players.find(player => player._id === id)?.name ?? 'Unavailable participant';
    const actorKey = () => getGame().epoch + ':' + getActor()._id;
    const button = (parent, text, action) => {
        const element = add(parent,'button',text);
        element.type = 'button';
        element.onclick = action;
        return element;
    };

    function context() {
        const game = getGame();
        const actor = getActor();
        let council = game.council;
        if (controller && council) {
            if (sandbox?.key === actorKey() && sandbox.revision === game.revision) council = sandbox.council;
            else {
                council = { ...council };
                for (const key of ['jury','session','collective']) if (council[key]) {
                    council[key] = { ...council[key], eligible:false, own:undefined };
                }
            }
        }
        const open = Boolean(council?.policy.enabled && !(council.activateAt > game.roundNumber) && game.status === 'active');
        return { game, actor, council, open, living: game.players.filter(player => player.alive) };
    }

    function deadline(round) {
        const game = getGame();
        const time = round === game.roundNumber + 1 && game.nextRoundAt;
        return 'Opening of R' + round + (time ? ' · ' + new Date(time).toLocaleString(undefined,game.daily ? {timeZone:game.daily.zone,timeZoneName:'short'} : undefined) : '');
    }

    function decisions(data = context()) {
        const { council, actor, open } = data;
        if (!open) return { jury:false, legislation:false, victory:false };
        return {
            jury: !actor.alive && Boolean(council.jury?.eligible && council.jury.pool && council.jury.own === undefined),
            legislation: !actor.alive && Boolean(council.session?.eligible && council.session.proposals.length && council.session.own === undefined),
            victory: actor.alive && Boolean(council.collective?.eligible && council.collective.own === undefined)
        };
    }

    async function submit(panel, input, onSaved) {
        if (submitting) return;
        const [, status] = nodes(panel);
        const key = actorKey();
        const { game, actor } = context();
        submitting = true;
        status.textContent = 'Saving…';
        try {
            const response = await sessionRequest(endpoint + '/council', {
                method:'POST', headers:{ 'Content-Type':'application/json' },
                body:JSON.stringify({ ...input, revision:game.revision, ...(controller ? { actor:actor._id } : {}) })
            });
            if (!response.ok) throw new Error(await response.text());
            const result = await response.json();
            onSaved?.();
            if (actorKey() === key && result.revision >= getGame().revision) {
                if (controller) {
                    pendingRequest = undefined;
                    sandbox = {key,revision:result.revision,council:result.council};
                }
                else if (result.revision === getGame().revision) getGame().council = result.council;
                status.textContent = input.action.endsWith('Vote') ? 'Your private response was saved.' : 'Council updated.';
                render();
            }
            await refresh();
        } catch (error) {
            if (actorKey() === key) status.textContent = error.message;
            await refresh();
        } finally {
            submitting = false;
        }
    }

    function responseText(own, choices) {
        if (own === undefined) return 'Your ballot is unsubmitted.';
        if (own === null) return 'Your response: Abstained (saved).';
        return 'Your response: ' + (choices.find(([value]) => value === own)?.[1] || 'Previously selected option') + ' (saved).';
    }

    function voteChoice(parent, panel, window, action, choice, text) {
        const element = button(parent,text,() => submit(panel,{action,choice,closes:window.closes}));
        element.dataset.ballotControl = action + ':' + String(choice);
        element.setAttribute('aria-pressed',String(window.own === choice));
        return element;
    }

    const fields = {
        buildBridgeWood:'Bridge construction wood cost', healMetal:'Healing metal cost', production:'Owned factory output per round',
        mountainCost:'Mountain entry AP cost', riverCost:'River entry AP cost', factoryCollectionRange:'Neutral factory collection radius',
        rebuildFactoryWood:'Factory rebuilding wood cost', apIncome:'Regular AP income per round', upgradeCost:'Base AP price of a range upgrade',
        fortWood:'Fortification wood cost'
    };

    function billEffect(parent, id, council, { proposal, active } = {}) {
        const game = getGame();
        const bill = { ...councilBills[id], ...(active ? active.modifier : council.rules.bills?.[id]) };
        const settings = active ? game.settings : { ...game.settings, ...game.pending };
        const law = { bill:id, modifier:{ changes:bill.changes,range:bill.range } };
        const effective = effectiveSettings(settings,law);
        const detail = add(parent,'div');
        detail.className = 'bill-effect';
        heading(detail,'What changes');
        const list = add(detail,'ul');
        for (const field of [...Object.keys(bill.changes || {}),...(bill.zero || [])]) {
            add(list,'li',(fields[field] || field) + ' · ' + (settings[field] ?? 1) + ' → ' + effective[field]);
        }
        if (bill.range !== undefined) add(list,'li','Effective attack range ' + (bill.range >= 0 ? '+' : '') + bill.range
            + ' tiles, with a minimum of one. Base range ' + settings.baseRange + ' → ' + effectiveAttackRange(settings.baseRange,law) + ' effective tiles on ordinary terrain.');
        if (id === 'appropriation') add(list,'li',proposal?.target && proposal.material
            ? name(proposal.target) + ' receives 4 ' + proposal.material + '. The recipient must still be alive when the bill passes.'
            : 'One living recipient receives 4 wood or 4 metal, as specified in the proposal.');
        if (id === 'shipment') add(list,'li','Queues an extra supply drop in the next available slot, with two rounds of public notice.');
        if (id === 'embargo') add(list,'li','Blocks all wood and metal transfers. AP-only transfers remain available.');
        if (id === 'demobilize') add(list,'li','Jury awards and supply drops can still grant AP.');
        const closes = council.session?.closes;
        if (active) {
            add(detail,'p','Expires ' + deadline(active.expires) + '.');
            const until = council.cooldowns[bill.group || id];
            if (until > game.roundNumber) add(detail,'p','On cooldown until R' + until + '.');
        }
        else if (closes !== undefined) {
            add(detail,'p','If passed: effective ' + deadline(closes) + (bill.duration ? ', expires at the opening of R' + (closes + bill.duration) + '.' : '. One-time effect.'));
        } else add(detail,'p',bill.duration ? 'Duration: ' + bill.duration + ' rounds.' : 'One-time effect.');
        if (!active) {
            add(detail,'p','Cooldown: ' + bill.cooldown + ' round' + (bill.cooldown === 1 ? '' : 's')
                + (bill.cooldown && closes !== undefined ? ' · If passed, available again at R' + (closes + bill.duration + bill.cooldown) : '')
                + (bill.group ? ' · Shared by ' + Object.entries(councilBills).filter(([,entry]) => entry.group === bill.group).map(([,entry]) => entry.name).join(', ') : '') + '.');
        }
    }

    function requirements(council, id) {
        const { minimum, numerator, denominator, inclusive } = council.legislationRequirements[id];
        const fraction = denominator === 100 ? numerator + '%' : numerator + '/' + denominator;
        return 'At least ' + minimum + ' eligible jurors. Needs ' + (inclusive ? 'at least ' : 'more than ') + fraction
            + ' of ' + (council.session?.castVotes ? 'valid votes cast' : 'all eligible jurors') + ' to support it.';
    }

    function billLock(council, id) {
        const rule = councilBills[id];
        if (council.disabled[id]) return 'Disabled by the administrator.';
        if (id === 'shipment' && !council.policy.events) return 'Supply events are disabled.';
        if (council.session.size < council.legislationRequirements[id].minimum) return 'Too few eligible jurors.';
        const until = council.cooldowns[rule.group || id];
        if (until > council.session.closes) return 'On cooldown until R' + until + '.';
        return '';
    }

    function proposalForm(parent, { council, actor, living, open }, selectedBill) {
        const session = council.session;
        if (!open || actor.alive || !session.eligible) return;
        if (session.proposals.some(item => item.proposer === actor._id)) {
            add(parent,'p','You have already published a proposal for this session.');
            return;
        }
        const key = actorKey();
        const draft = drafts.get(key) || { bill:'',argument:'',target:'',material:'wood' };
        if (selectedBill) draft.bill = selectedBill;
        drafts.set(key,draft);
        const form = add(parent,'form');
        form.className = 'bill-proposal';
        heading(form,'Compose proposal');
        add(form,'p','The bill name and your optional argument will be public.');
        function field(type, label, id) {
            const wrapper = add(form,'label',label);
            const input = add(wrapper,type);
            input.name = id;
            input.oninput = () => { draft[id] = input.value; };
            return input;
        }
        const choice = field('select','Bill type','bill');
        choice.add(new Option('Choose a bill',''));
        for (const [id,bill] of Object.entries(councilBills)) {
            const locked = billLock(council,id);
            choice.add(new Option(bill.name + (locked ? ' · ' + locked : ''),id));
        }
        choice.value = draft.bill;
        const preview = add(form,'div');
        preview.className = 'bill-preview';
        const argument = field('textarea','Public argument','argument');
        argument.maxLength = 600;
        argument.value = draft.argument;
        const target = field('select','Recipient','target');
        target.replaceChildren(new Option('Choose a recipient',''),...living.map(player => new Option(player.name,player._id)));
        target.value = draft.target;
        const material = field('select','Material','material');
        material.replaceChildren(new Option('Wood','wood'),new Option('Metal','metal'));
        material.value = draft.material;
        const publish = add(form,'button','Publish proposal');
        publish.type = 'submit';
        function update() {
            const id = choice.value;
            preview.replaceChildren();
            target.parentElement.hidden = material.parentElement.hidden = id !== 'appropriation';
            target.required = id === 'appropriation';
            publish.disabled = !id || Boolean(billLock(council,id));
            if (!id) return;
            add(preview,'p',requirements(council,id));
            const locked = billLock(council,id);
            if (locked) add(preview,'p',locked);
            billEffect(preview,id,council,{proposal:{target:target.value,material:material.value}});
        }
        for (const select of [choice,target,material]) select.onchange = () => {
            draft[select.name] = select.value;
            update();
        };
        form.onsubmit = event => {
            event.preventDefault();
            if (publish.disabled) return;
            submit(library,{action:'proposal',bill:choice.value,title:councilBills[choice.value].name,argument:argument.value,
                ...(choice.value === 'appropriation' ? {target:target.value,material:material.value} : {})},() => { drafts.delete(key); library.close(); });
        };
        update();
    }

    function describeBill(parent, id, proposal) {
        if (!councilBills[id]) return;
        const { council } = context();
        billEffect(parent,id,council || {rules:{}},{proposal});
        if (council) add(parent,'p',requirements(council,id));
    }

    function canPropose({council,actor,open}) {
        return open && !actor.alive && council.session?.eligible
            && !council.session.proposals.some(proposal=>proposal.proposer===actor._id);
    }

    function renderLibrary(data, revalidate = false) {
        if (!library.open) return;
        const fragment = document.createDocumentFragment();
        const query = filter.value.trim().toLocaleLowerCase();
        const eligible = proposing && canPropose(data);
        const { council } = data;
        if (proposing && !eligible) add(fragment,'p','Proposal entry is closed for the current actor.');
        const cards = add(fragment,'div');
        cards.className = 'bill-grid';
        for (const [id,bill] of Object.entries(councilBills)) {
            const category = bill.min===6 ? 'major' : 'minor';
            if (tier.value!=='all' && category!==tier.value || !bill.name.toLocaleLowerCase().includes(query)) continue;
            const card = add(cards,'article');
            card.className = 'bill-card';
            heading(card,bill.name);
            add(card,'p',category==='major' ? 'Major bill' : 'Minor bill');
            describeBill(card,id);
            if (eligible) {
                const lock = billLock(council,id);
                const pick = button(card,lock || 'Choose ' + bill.name,() => {
                    compose.replaceChildren();
                    proposalForm(compose,data,id);
                    compose.querySelector('select')?.focus();
                });
                pick.disabled = Boolean(lock);
            }
        }
        if (!cards.childElementCount) add(fragment,'p','No bills match your search.');
        catalog.replaceChildren(fragment);
        const focused = compose.contains(document.activeElement) ? document.activeElement : null;
        const caret = focused && [focused.name,focused.selectionStart,focused.selectionEnd];
        if (revalidate || libraryActor!==actorKey() || !eligible) compose.replaceChildren();
        libraryActor=actorKey();
        if (eligible && !compose.childElementCount && drafts.get(actorKey())?.bill) proposalForm(compose,data);
        if (revalidate && caret?.[0]) {
            const replacement = compose.querySelector('form')?.elements.namedItem(caret[0]);
            replacement?.focus({preventScroll:true});
            if (Number.isInteger(caret[1])) replacement?.setSelectionRange(caret[1],caret[2]);
        }
    }

    function openLibrary(asProposer) {
        proposing=asProposer;
        compose.replaceChildren();
        filter.value='';
        tier.value='all';
        library.querySelector('[data-council-status]').textContent='';
        library.querySelector('h2').textContent=proposing ? 'Propose a bill' : 'Bill library';
        library.showModal();
        renderLibrary(context());
        filter.focus();
    }

    document.getElementById('law-library-open').onclick=()=>openLibrary(false);
    filter.oninput=tier.onchange=()=>renderLibrary(context());

    function renderLaw(council) {
        const active = council?.active;
        const game = getGame();
        const signature = JSON.stringify([active,game.settings,game.roundNumber,game.nextRoundAt,council?.cooldowns]);
        if (signature===lawSignature) return;
        lawSignature=signature;
        const expanded = liveLaw.querySelector('details')?.open ?? false;
        liveLaw.replaceChildren();
        liveLaw.hidden=!active;
        if (!active) return;
        const detail = add(liveLaw,'details');
        detail.open=expanded;
        add(detail,'summary','Active law · ' + councilBills[active.bill].name + ' · Expires R' + active.expires);
        billEffect(detail,active.bill,council,{active});
    }

    function jury(parent, data) {
        const { council, actor, living, open } = data;
        const window = council.jury;
        const policy = council.rules;
        heading(parent,actor.alive ? 'Jury AP ballot' : '1. Award AP');
        add(parent,'p','One AP per ' + policy.awardRatio + ' eligible jurors, capped at ' + policy.awardCap + ' AP.');
        if (!window || council.policy.jury === false) {
            add(parent,'p','No jury ballot is open.');
            return;
        }
        add(parent,'p',window.pool + ' AP available · ' + window.size + ' eligible jurors · Closes ' + deadline(window.closes));
        const choices = living.map(player => [player._id,player.name]);
        if (window.eligible && !actor.alive) add(parent,'p',responseText(window.own,choices));
        if (!open || actor.alive || !window.eligible || !window.pool) {
            add(parent,'p',!open ? 'Voting is closed.' : actor.alive ? 'Only eliminated participants may vote on jury AP.'
                : !window.eligible ? 'You were outside the electorate when this ballot opened.' : 'The current electorate earns no AP this round.');
            return;
        }
        const group = add(parent,'div');
        group.className = 'juror-candidates';
        for (const [id,label] of choices) voteChoice(group,councilPanel,window,'juryVote',id,'Award AP to ' + label);
        voteChoice(parent,councilPanel,window,'juryVote',null,'Abstain');
    }

    function legislation(parent, data) {
        const { council, actor, living, open } = data;
        const window = council.session;
        heading(parent,'Proposed laws');
        if (!window || council.policy.legislation === false) {
            add(parent,'p','No legislative session is open.');
            return;
        }
        add(parent,'p',window.size + ' eligible jurors · Closes ' + deadline(window.closes));
        const rules = add(parent,'details');
        rules.open = councilPanel.querySelector('[data-voting-rules]')?.open ?? false;
        rules.dataset.votingRules = '';
        add(rules,'summary','Voting rules');
        add(rules,'p','Minor bills: ' + requirements(council,'medical') + ' Major bills: ' + requirements(council,'embargo'));
        add(rules,'p','The sole qualifying proposal with the most support takes effect.'
            + (window.castVotes ? ' Abstentions and non-votes are excluded.' : ' This open session follows its original voting rules.'));
        const choices = window.proposals.map(item => [item.id,item.title]);
        const canVote = open && !actor.alive && window.eligible && choices.length > 0;
        if (!choices.length) add(parent,'p','No proposals have been published.');
        if (window.eligible && !actor.alive) add(parent,'p',responseText(window.own,choices));
        if (actor.alive || !window.eligible) add(parent,'p',actor.alive ? 'Only jurors can propose or support bills.'
            : 'You were outside the electorate when this session opened.');
        for (const proposal of window.proposals) {
            const card = add(parent,'article');
            card.className = 'bill-card';
            heading(card,proposal.title);
            add(card,'p',councilBills[proposal.bill].name + ' · Proposed by ' + name(proposal.proposer));
            if (proposal.argument) add(card,'p',proposal.argument);
            billEffect(card,proposal.bill,council,{proposal});
            add(card,'p',requirements(council,proposal.bill));
            const lock = billLock(council,proposal.bill);
            if (lock) add(card,'p',lock);
            if (council.active?.expires > window.closes) add(card,'p','The current law must expire before another bill can take effect.');
            if (canVote) voteChoice(card,councilPanel,window,'billVote',proposal.id,'Support ' + proposal.title);
        }
        if (canVote) voteChoice(parent,councilPanel,window,'billVote',null,'Abstain / withdraw support');
        if (canPropose({council,actor,open})) button(parent,'Propose a bill',()=>openLibrary(true));
        else if (!actor.alive && window.proposals.some(item=>item.proposer===actor._id)) {
            add(parent,'p','You have already published a proposal for this session.');
        }
    }

    const outcomes = {
        enacted:'Law enacted',expired:'Law expired',legislationClosed:'No bill enacted',collectivePassed:'Collective victory approved',
        collectiveFailed:'Collective victory did not pass',collectiveCancelled:'Collective proposal cancelled',testPoliticsCleared:'Test politics cleared',
        juryOpened:'Jury ballot opened',legislationOpened:'Legislative session opened',councilActivated:'Council activated',manualAward:'Manual Council award'
    };

    function history(parent, { council }) {
        heading(parent,'Recent outcomes');
        const list = add(parent,'ol');
        const events = council.results.filter(event => event.type === 'jury' || Object.hasOwn(outcomes,event.type));
        if (!events.length) add(list,'li','No political outcomes yet.');
        for (const event of events.slice().reverse()) {
            const result = event.type === 'jury' ? event.awards.map(row => name(row.actor) + ' +' + row.amount + ' AP').join(', ') || 'No jury award'
                : outcomes[event.type] + (event.bill ? ' · ' + councilBills[event.bill].name : '');
            add(list,'li','R' + event.round + ' · ' + result);
        }
        if (!council.report) return;
        heading(parent,'Postgame totals');
        for (const [id, stats] of Object.entries(council.report)) add(parent,'p',name(id) + ' · '
            + Object.entries(stats).map(([field,value]) => field.replace(/[A-Z]/g,letter => ' ' + letter.toLowerCase()) + ' ' + value).join(' · '));
    }

    function overview(parent, data) {
        const { council } = data;
        heading(parent,'Current law');
        if (!council.active) add(parent,'p','No temporary law is in effect.');
        else add(parent,'p',councilBills[council.active.bill].name + ' · Expires R' + council.active.expires);
    }

    function drawCouncil(parent, data) {
        const { council, actor, game } = data;
        if (!actor.alive) {
            const label = add(parent,'p','Eliminated: ' + actor.name);
            label.className = 'juror-identity';
        }
        add(parent,'h2',actor.alive ? 'Politics' : 'Juror panel');
        add(parent,'p','Round ' + game.roundNumber + ' · ' + data.living.length + ' survivors');
        if (!actor.alive) {
            const links = add(parent,'nav');
            links.className = 'political-choices';
            links.setAttribute('aria-label','Political workspace links');
            const map = add(links,'a','Battlefield');
            map.href = '#bop-map';
            button(links,'Planning',() => document.getElementById('planning-toggle').click());
            const notices = add(links,'a','Notifications');
            notices.href = '#game-notifications';
            notices.onclick = event => { event.preventDefault(); document.getElementById('game-activity-open').click(); };
        }
        if (!actor.alive) {
            add(parent,'p','Inspect the public battlefield and vote even when military orders are closed.');
            if (!council) {
                add(parent,'p','Council is unavailable in this campaign.');
                return;
            }
            if (!council.policy.enabled) add(parent,'p','Council is suspended by game policy.');
            if (council.activateAt) add(parent,'p','Council activates ' + deadline(council.activateAt) + '.');
            overview(parent,data);
            for (const [id, draw] of [['Jury',jury],['Legislation',legislation],['History',history]]) {
                const block = add(parent,id==='History' ? 'details' : 'section');
                if (id==='History') {
                    block.open = document.getElementById('juror-history')?.open ?? false;
                    add(block,'summary','Recent outcomes');
                }
                block.tabIndex = -1;
                block.className = 'juror-section';
                block.id = 'juror-' + id.toLowerCase();
                draw(block,data);
            }
            return;
        }
        if (!council) {
            add(parent,'p','An administrator can activate Council for this older campaign.');
            return;
        }
        if (!council.policy.enabled) add(parent,'p','Council is suspended by game policy.');
        if (council.activateAt) add(parent,'p','Council activates ' + deadline(council.activateAt) + '.');
        button(parent,decisions(data).victory ? 'Review outstanding Victory vote' : 'View Victory',() =>
            document.querySelector('[data-live-pane="victory"]').scrollIntoView({block:'start'}));
        const legislationBlock = add(parent,'section');
        legislationBlock.id = 'juror-legislation';
        legislation(legislationBlock,data);
        const outcomes = add(parent,'details');
        outcomes.id = 'politics-outcomes';
        outcomes.open = document.getElementById('politics-outcomes')?.open ?? false;
        add(outcomes,'summary','Recent outcomes');
        history(outcomes,data);
    }

    function drawVictory(parent, { council, actor, game, open }) {
        add(parent,'h2','Victory');
        const progress = council?.victory;
        const window = council?.collective;
        const outcome = council?.results.filter(event => event.type.startsWith('collective')).at(-1);
        const reason = !council?.policy.collective ? 'Collective victory is disabled by game policy.'
            : !open ? 'Voting is unavailable while Council is closed.'
            : !actor.alive ? 'Only surviving participants can vote.'
            : progress.survivors < progress.minimumSurvivors ? 'At least ' + progress.minimumSurvivors + ' survivors are required.'
            : progress.eliminated < progress.requiredEliminations ? 'The elimination threshold has not been met.'
            : council.collectiveAfter > game.roundNumber ? 'A new proposal is available from R' + council.collectiveAfter + '.'
            : '';
        const resolved = ['finished','terminated'].includes(game.status) || outcome && council.collectiveAfter > game.roundNumber;
        const phase = resolved ? 'Resolved' : window && open ? 'Voting' : reason ? 'Locked' : 'Eligible';
        const badge = add(parent,'strong',phase);
        badge.className = 'political-state';
        if (progress) {
            add(parent,'p',progress.eliminated + ' eliminated · ' + progress.requiredEliminations + ' required · ' + progress.survivors + ' survivors');
            const meter = add(parent,'progress');
            meter.max = Math.max(1,progress.requiredEliminations);
            meter.value = Math.min(progress.eliminated,meter.max);
            meter.setAttribute('aria-label','Elimination progress');
        }
        if (game.status === 'finished' && game.winners?.length) add(parent,'p','Winners: ' + game.winners.map(name).join(', '));
        else if (game.status === 'finished' && game.winner) add(parent,'p','Winner: ' + name(game.winner));
        if (outcome) add(parent,'p',outcomes[outcome.type] + ' at R' + outcome.round + '.');
        if (reason && !['finished','terminated'].includes(game.status)) add(parent,'p',reason);
        if (phase === 'Eligible') button(parent,'Propose collective victory',() => submit(victoryPanel,{action:'collectivePropose'}));
        if (!window) return;
        add(parent,'p','Closes ' + deadline(window.closes) + '. All survivors must consent. The result is decided at the round boundary.');
        if (!window.eligible || !actor.alive) return;
        const choices = [[true,'Consented'],[false,'Refused']];
        add(parent,'p',responseText(window.own,choices));
        if (!open) return;
        const group = add(parent,'div');
        group.className = 'political-choices';
        voteChoice(group,victoryPanel,window,'collectiveVote',true,'Consent');
        voteChoice(group,victoryPanel,window,'collectiveVote',false,'Refuse');
        voteChoice(group,victoryPanel,window,'collectiveVote',null,'Abstain');
    }

    function render() {
        const data = context();
        renderLaw(data.council);
        const common = JSON.stringify([data.game.roundNumber,data.game.status,data.game.settingsVersion,data.game.settings,data.game.pending,data.game.nextRoundAt,
            actorKey(),data.actor.alive,data.council,data.living.map(player => [player._id,player.name]),data.game.winner,data.game.winners]);
        if (library.open && library.dataset.signature!==common) {
            library.dataset.signature=common;
            renderLibrary(data,true);
        }
        const windows = [data.council?.jury?.closes,data.council?.session?.closes,data.council?.collective?.closes];
        for (const [panel, draw, signature, statusScope] of [
            [councilPanel,drawCouncil,common,[actorKey(),...windows.slice(0,2)].join(':')],
            [victoryPanel,drawVictory,common,[actorKey(),windows[2]].join(':')]
        ]) {
            if (signatures.get(panel) === signature) continue;
            signatures.set(panel,signature);
            const [content,status] = nodes(panel);
            if (panel.dataset.politicalStatusScope !== statusScope) {
                status.textContent = '';
                panel.dataset.politicalStatusScope = statusScope;
            }
            const focus = document.activeElement;
            const keep = content.contains(focus) && focus.name && { name:focus.name, start:focus.selectionStart, end:focus.selectionEnd };
            const focusedBallot = content.contains(focus) && focus.dataset.ballotControl;
            const fragment = document.createDocumentFragment();
            draw(fragment,data);
            content.replaceChildren(fragment);
            if (keep) {
                const replacement = [...content.querySelectorAll('[name]')].find(field => field.name === keep.name);
                replacement?.focus({preventScroll:true});
                if (Number.isInteger(keep.start)) replacement?.setSelectionRange(keep.start,keep.end);
            } else if (focusedBallot) {
                [...content.querySelectorAll('[data-ballot-control]')].find(control => control.dataset.ballotControl === focusedBallot)
                    ?.focus({preventScroll:true});
            }
        }
    }

    function openSection(value) {
        const target = document.getElementById('juror-' + value.toLowerCase());
        target?.focus({preventScroll:true});
        target?.scrollIntoView({block:'start'});
    }

    async function sync(force = false) {
        render();
        const { game,actor } = context();
        if (!controller || !actor.fictional || !game.council?.policy.enabled) return;
        const key = actorKey();
        if (pendingRequest?.key === key || !force && sandbox?.key === key && sandbox.revision === game.revision) return;
        const request = { key,revision:game.revision };
        pendingRequest = request;
        try {
            const response = await fetch(endpoint + '/council?actor=' + encodeURIComponent(actor._id), { signal:AbortSignal.timeout(8000) });
            if (!response.ok) return;
            const snapshot = await response.json();
            if (pendingRequest === request && actorKey() === key && snapshot.revision === getGame().revision) {
                sandbox = { ...snapshot,key };
                render();
            }
        } catch (error) { /* Retry with the next state poll. */ }
        finally { if (pendingRequest === request) pendingRequest = undefined; }
    }

    return { decisions, context, render, sync, openSection, describeBill };
}
