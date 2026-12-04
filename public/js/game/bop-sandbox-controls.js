function sandboxControls({ getGame, getActor, getTile, request, choose, changed }) {
    const e = id => document.getElementById(id);
    const fields = ['hp','ap','wood','metal','range'];
    const number = id => e(id).valueAsNumber;
    const actorMenu = e('sandbox-actor');

    function sync(resetInputs = false) {
        const game = getGame();
        const actor = getActor();
        if (!actor) return;
        const signature = game.players.map(player=>[player._id,player.name,player.alive].join(':')).join('|');
        if (actorMenu.dataset.players !== signature) {
            actorMenu.replaceChildren(...game.players.map(p=>new Option(p.name+(p.alive?'':' · eliminated'),p._id)));
            actorMenu.dataset.players=signature;
            const owner=e('sandbox-factory-owner');
            const previous=owner.value;
            owner.replaceChildren(new Option('Neutral',''),...game.players.filter(p=>p.alive).map(p=>new Option(p.name,p._id)));
            owner.value=previous;
        }
        actorMenu.value=actor._id;
        e('sandbox-subject').textContent=actor.name+' · '+(actor.alive?'Living':'Eliminated');
        e('sandbox-tile').textContent='Selected tile '+coordinateLabel(getTile());
        if (resetInputs) {
            for(const field of fields)e('sandbox-reserve-'+field).value=actor[field];
            e('sandbox-clock').value=game.clockMode;
            e('sandbox-minutes').value=game.settings.roundInterval;
            e('sandbox-eliminate').checked=false;
            for(const input of document.querySelectorAll('[data-rule]'))input.value=game.pending[input.dataset.rule]??game.settings[input.dataset.rule];
            if(e('setup-unit'))e('setup-unit').value='minutes';
            drawBopMap(e('setup-map'),{...game,players:[]});
            e('setup-map-count').textContent=game.size.width+'×'+game.size.height+' · Current sandbox map';
        }
        const logs=(game.interventions||[]).slice(-25).reverse().map(event=>{
            const row=document.createElement('p');
            row.textContent='R'+event.round+' · '+event.actor+' · '+event.action+(event.details.reason?' · '+event.details.reason:'');
            return row;
        });
        e('sandbox-history').replaceChildren(...logs);
        document.querySelector('[data-sandbox-action="advance"]').disabled=game.clockMode!=='manual'||game.status!=='active';
        document.querySelector('[data-sandbox-action="pause"]').disabled=game.clockMode!=='timed'||game.status!=='active';
        document.querySelector('[data-sandbox-action="resume"]').disabled=game.status!=='paused';
    }

    function control(kind) {
        const game=getGame();
        const action=['position','fort','bridge','factory'].includes(kind)?'correction':kind;
        const payload={action,kind,target:getActor()._id,tile:getTile(),revision:game.revision,confirm:true,reason:e('sandbox-reason').value};
        if(kind==='advance')payload.count=number('sandbox-round-count');
        if(kind==='clock')Object.assign(payload,{clockMode:e('sandbox-clock').value,duration:{value:number('sandbox-minutes'),unit:'minutes'}});
        if(kind==='reserves')Object.assign(payload,{values:Object.fromEntries(fields.map(field=>[field,number('sandbox-reserve-'+field)])),
            eliminate:e('sandbox-eliminate').checked});
        if(action==='correction')Object.assign(payload,{present:e('sandbox-present').checked,operational:e('sandbox-present').checked,
            owner:e('sandbox-factory-owner').value||null,stored:number('sandbox-factory-stock')});
        if(kind==='settings'){
            payload.settings={};
            for(const input of document.querySelectorAll('[data-rule]')){
                const key=input.dataset.rule;
                const previous=game.pending[key]??game.settings[key];
                if(key==='roundInterval'){
                    const unit=e('setup-unit').value;
                    const factor={minutes:1,hours:60,days:1440}[unit];
                    if(input.valueAsNumber*factor!==previous)payload.duration={value:input.valueAsNumber,unit};
                }else if(input.valueAsNumber!==previous)payload.settings[key]=input.valueAsNumber;
            }
        }
        const prompt=kind==='reset'?'Reset to the opening? A new test epoch starts and saved plans stay separate.'
            :kind==='clock'?'Apply clock mode? Timed mode starts a fresh deadline.':'Apply this sandbox test intervention?';
        if(confirm(prompt))request(payload,kind);
    }
    actorMenu.onchange=event=>{choose(event.target.value);sync(true);changed();};
    document.querySelectorAll('[data-sandbox-action]').forEach(button=>button.onclick=()=>control(button.dataset.sandboxAction));
    return sync;
}
