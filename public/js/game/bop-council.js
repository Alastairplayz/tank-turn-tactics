function councilPanel(panel, getGame, getActor, endpoint, controller, locate, refresh, victoryOnly = false) {
    const content = panel.querySelector('[data-council-content]');
    const status = panel.querySelector('[data-council-status]');
    const { councilBills } = bopRules;
    let signature;
    let requested;
    let sandbox;
    let submitting = false;

    const make = (tag, text) => {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const add = (parent, tag, text) => parent.appendChild(make(tag,text));
    const button = (parent, text, action) => {
        const node = add(parent,'button',text);
        node.type = 'button';
        node.onclick = action;
        return node;
    };
    const label = (parent, title, field) => add(parent,'label',title + ' ').appendChild(field);
    const name = id => getGame().players.find(player => player._id === id)?.name ?? 'Participant';

    async function submit(input) {
        if (submitting) return;
        submitting = true;
        const actor = getActor();
        status.textContent = 'Saving…';
        try {
            const response = await sessionRequest(endpoint + '/council', {
                method:'POST', headers:{ 'Content-Type':'application/json' },
                body:JSON.stringify({ ...input, revision:getGame().revision, ...(controller ? { actor:actor._id } : {}) })
            });
            if (!response.ok) throw new Error(await response.text());
            const result = await response.json();
            if (getActor()._id === actor._id) {
                if (controller) sandbox = result.council;
                else getGame().council = result.council;
                draw();
            }
            status.textContent = input.action.endsWith('Vote') ? 'Your private response was saved.' : 'Council updated.';
            await refresh();
        } catch (error) {
            status.textContent = error.message;
            await refresh();
        } finally {
            submitting = false;
        }
    }

    function vote(parent, title, window, choices, action, enabled) {
        if (!window?.eligible || !enabled) return;
        const section = add(parent,'fieldset');
        add(section,'legend',title + ' · closes at R' + window.closes);
        const select = label(section,'Your response',make('select'));
        select.replaceChildren(new Option('Abstain',''), ...choices.map(([value,text]) => new Option(text,value)));
        if (window.own !== undefined && window.own !== null) select.value = String(window.own);
        add(section,'p',window.own === undefined ? 'No response saved' : 'Your response is saved');
        button(section,'Save response',() => submit({ action, closes:window.closes,
            choice:select.value === '' ? null : action === 'collectiveVote' ? select.value === 'true' : select.value }));
    }

    function describe(bill) {
        const changes = Object.entries(bill.changes || {}).map(([key,delta]) =>
            key.replace(/[A-Z]/g,char => ' ' + char.toLowerCase()) + ' ' + (delta > 0 ? '+' : '') + delta);
        return [bill.note, ...changes, ...(bill.zero || []).map(key => key + ' becomes zero'),
            bill.range && 'effective attack range ' + (bill.range > 0 ? '+' : '') + bill.range,
            bill.duration ? bill.duration + ' round(s)' : 'One-time effect', 'Cooldown ' + bill.cooldown].filter(Boolean).join(' · ');
    }

    function legislation(fragment, council, active, actor, living) {
        const session = council.session;
        if (!session) return;
        const space = add(fragment,'section');
        space.id = 'council-bills';
        add(space,'h3','Legislation · closes at R' + session.closes);
        add(space,'p','Minor bills require a majority of eligible jurors. Major bills require two thirds.');
        for (const proposal of session.proposals) {
            const entry = add(space,'article');
            add(entry,'strong',proposal.title + ' · ' + name(proposal.proposer));
            add(entry,'p',councilBills[proposal.bill].name + ' · ' + describe(councilBills[proposal.bill])
                + (proposal.target ? ' · ' + name(proposal.target) + ' · ' + proposal.material : ''));
            add(entry,'p',proposal.argument);
        }
        vote(space,'Support a bill',session,session.proposals.map(item => [item.id,item.title]),'billVote',
            active && !actor.alive && session.proposals.length);
        if (!active || actor.alive || !session.eligible || session.proposals.some(item => item.proposer === actor._id)) return;
        const form = add(space,'fieldset');
        add(form,'legend','Propose a bill');
        const billChoice = label(form,'Bill',make('select'));
        for (const [id,bill] of Object.entries(councilBills)) {
            const minimum = bill.min===6 ? council.rules?.majorJurors ?? 6 : council.rules?.minorJurors ?? 3;
            const locked = session.size < minimum || council.disabled[id]
                || (council.cooldowns[bill.group || id] || 0) > session.closes || id === 'shipment' && !council.policy.events;
            const option = new Option(bill.name + (locked ? ' · locked' : ''),id);
            option.disabled = locked;
            billChoice.add(option);
        }
        const effect = add(form,'p');
        const title = label(form,'Title',make('input'));
        title.maxLength = 80;
        const argument = label(form,'Argument',make('textarea'));
        argument.maxLength = 600;
        const target = label(form,'Recipient',make('select'));
        for (const unit of living) target.add(new Option(unit.name,unit._id));
        const material = label(form,'Material',make('select'));
        material.replaceChildren(new Option('Wood','wood'),new Option('Metal','metal'));
        const publish = button(form,'Publish proposal',() => submit({ action:'proposal', bill:billChoice.value,
            title:title.value, argument:argument.value,
            ...(billChoice.value === 'appropriation' ? { target:target.value, material:material.value } : {}) }));
        const preview = () => {
            const standard = councilBills[billChoice.value];
            const bill = standard && {...standard,...council.rules?.bills?.[billChoice.value]};
            effect.textContent = bill ? describe(bill) + ' · Earliest effective R' + session.closes : 'No bills are currently eligible.';
            target.parentElement.hidden = material.parentElement.hidden = billChoice.value !== 'appropriation';
            publish.disabled = !bill;
        };
        billChoice.onchange = preview;
        preview();
    }

    function draw() {
        const game = getGame();
        const actor = getActor();
        const council = controller ? sandbox || game.council : game.council;
        const living = game.players.filter(player => player.alive);
        const next = JSON.stringify([game.roundNumber, game.status, actor?._id, actor?.alive, council, living.map(p => p._id)]);
        if (signature === next) return;
        signature = next;
        if (victoryOnly) {
            const fragment=make('div');
            add(fragment,'h2','Victory');
            const eliminated=game.players.length-living.length;
            const needed=Math.ceil(game.players.length/2);
            add(fragment,'p',living.length+' survivors · '+eliminated+' of '+needed+' required eliminations');
            const outcome=council?.results?.filter(event=>['collectivePassed','collectiveFailed','collectiveCancelled'].includes(event.type)).at(-1);
            if (outcome) add(fragment,'p',({collectivePassed:'Collective victory approved',collectiveFailed:'Collective victory did not pass',
                collectiveCancelled:'Collective proposal cancelled'})[outcome.type]+' at R'+outcome.round);
            const reason = !council?.policy.enabled || !council.policy.collective ? 'Collective victory is disabled by game policy.'
                : game.status!=='active' ? 'Voting is closed while the game is '+game.status+'.'
                : !actor.alive ? 'Only surviving players can vote.'
                : living.length<2 || eliminated<needed ? 'At least two must survive and half the opening roster must be eliminated.'
                : council.collectiveAfter>game.roundNumber ? 'Next eligible at R'+council.collectiveAfter+'.' : '';
            if (council?.collective) {
                add(fragment,'p','The proposal closes at R'+council.collective.closes+'.');
                vote(fragment,'Collective victory',council.collective,[['true','Consent'],['false','Do not consent']],'collectiveVote',!reason);
            } else if (!reason) button(fragment,'Propose collective victory',()=>submit({action:'collectivePropose'}));
            if (reason) add(fragment,'p',reason);
            content.replaceChildren(fragment);
            return;
        }
        if (!council?.policy.enabled) {
            content.replaceChildren(make('p',council ? 'Council is suspended by game policy.'
                : 'Council is awaiting activation for this older game. An administrator can review its activation.'));
            return;
        }
        const fragment = document.createDocumentFragment();
        const active = game.status === 'active';
        add(fragment,'h2',actor.alive ? 'Council and events' : 'Council chamber');
        add(fragment,'p','Round ' + game.roundNumber + ' · ' + living.length + ' survivors · ' + (game.players.length - living.length) + ' jurors'
            + (controller ? ' · Fictional role preview' : '') + (!active ? ' · ' + game.status : ''));
        if (!actor.alive) {
            const nav = add(fragment,'nav');
            nav.className = 'workspace-tabs council-nav';
            for (const [text,href] of [['Ballot','#council-ballot'],['Bills','#council-bills'],['Map','#bop-map']]) {
                const link = add(nav,'a',text);
                link.href = href;
            }
            if (!controller) button(nav,'Plans',() => document.getElementById('planning-toggle').click());
        }
        if (council.activateAt) add(fragment,'p','Council activates at the opening of R'+council.activateAt+'.');
        if (controller) add(fragment,'p','Fictional participant view · Only the selected actor’s private responses are displayed here.');
        add(fragment,'p','Surviving participants: ' + living.map(player => player.name).join(', '));
        if (council.active) {
            const bill = {...councilBills[council.active.bill],...council.active.modifier};
            add(fragment,'p',bill.name + ' · ' + describe(bill) + ' · expires at opening of R' + council.active.expires);
        } else add(fragment,'p','No temporary law is in effect.');
        const jury = add(fragment,'section');
        jury.id = 'council-ballot';
        if (council.jury) add(jury,'p','Jury pool ' + council.jury.pool + ' AP · ' + council.jury.size
            + ' eligible · closes at R' + council.jury.closes);
        vote(jury,'Award AP',council.jury,living.map(unit => [unit._id,unit.name]),'juryVote',active && council.jury?.pool > 0);
        legislation(fragment,council,active,actor,living);
        for (const drop of [council.drop,council.upcoming].filter(item => item && !item.claimed)) {
            const row = add(fragment,'p',(drop.shipment ? 'Emergency shipment · ' : 'Supply drop · ') + coordinateLabel(drop.tile) + ' · R' + drop.arrival + '–' + (drop.expires-1)
                + ' · ' + Object.entries(drop.reward).map(([field,amount]) => amount + ' ' + field.toUpperCase()).join(', '));
            button(row,'Locate drop',() => locate(drop.tile));
        }
        if (council.results.length) {
            add(fragment,'h3','Recent outcomes');
            const list = add(fragment,'ul');
            const labels = { enacted:'Enacted', expired:'Expired', legislationClosed:'No bill enacted', collectivePassed:'Collective victory approved',
                collectiveFailed:'Collective victory did not pass', collectiveCancelled:'Collective vote cancelled', juryOpened:'Private jury ballot opened', legislationOpened:'Legislative session opened',
                dropAnnounced:'Supply drop announced', dropExpired:'Supply drop expired', dropCancelled:'Supply drop cancelled',dropArrived:'Supply drop arrived',councilActivated:'Council activated',manualAward:'Manual Council award' };
            for (const event of council.results.slice(-8).reverse()) {
                const words = event.type === 'jury' ? (event.awards.map(row => name(row.actor) + ' +' + row.amount + ' AP').join(', ') || 'No jury award')
                    : labels[event.type] + (event.bill ? ' · ' + councilBills[event.bill].name : '');
                add(list,'li','R' + event.round + ' · ' + words);
            }
        }
        if (council.report) {
            add(fragment,'h3','Postgame totals');
            for (const [id,stats] of Object.entries(council.report)) {
                add(fragment,'p',name(id) + ' · ' + Object.entries(stats).map(([key,value]) =>
                    key.replace(/[A-Z]/g,char => ' ' + char.toLowerCase()) + ' ' + value).join(' · '));
            }
        }
        content.replaceChildren(fragment);
    }

    return () => {
        const actor = getActor();
        if (controller && !panel.hidden && getGame().council?.policy.enabled) {
            const key = getGame().revision + ':' + actor._id;
            if (actor.fictional && requested !== key) {
                requested = key;
                sandbox = undefined;
                fetch(endpoint + '/council?actor=' + encodeURIComponent(actor._id)).then(response => {
                    if (!response.ok) throw new Error('Could not refresh the fictional ballot.');
                    return response.json();
                }).then(data => {
                    if (requested === key) { sandbox = data.council; draw(); }
                }).catch(error => { status.textContent = error.message; });
            } else if (!actor.fictional) {
                requested = undefined;
                sandbox = undefined;
            }
        }
        draw();
    };
}
