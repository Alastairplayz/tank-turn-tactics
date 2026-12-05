for (const panel of document.querySelectorAll('[data-admin-command]')) {
    const form = panel.querySelector('form');
    const status = form.querySelector('[role=status]');
    const examples = {
        councilInitialize:'Effective at the next boundary in a running game. No past awards or drops are created.',
        councilRules:'Example: {"rules":{"awardRatio":3,"awardCap":3,"minorJurors":3,"majorJurors":6}}',
        councilOverride:'Example: {"operation":"award","target":"actor ID","amounts":{"ap":1}}',
        clock:'Examples: {"clockMode":"manual"}, {"clockMode":"timed"}, or {"clockMode":"session","schedule":{"zone":"UTC","duration":60,"once":[],"weekly":[{"day":"Monday","time":"18:00"}]}}',
        restoreActor:'Example: {"target":"actor ID","tile":{"x":0,"y":0},"values":{"hp":1,"ap":0,"wood":0,"metal":0,"range":1}}',
        correction:'Example: {"kind":"terrain","tile":{"x":0,"y":0},"terrain":"F"}. Also supports factorySite (add/remove/move) and loot.',
        reset:'Restore the stored sandbox opening and start a new test epoch. Plans remain saved.'
    };
    const update = () => { form.querySelector('[data-admin-example]').textContent=examples[form.elements.action.value]; };
    form.elements.action.onchange=update;
    update();
    window.addEventListener('bop-council-revision',event=>{ panel.dataset.revision=event.detail; });
    form.onsubmit=async event=>{
        event.preventDefault();
        try {
            const action=form.elements.action.value;
            const values=JSON.parse(form.elements.values.value);
            if (!values || typeof values!=='object' || Array.isArray(values)) throw new Error('Enter a JSON object.');
            const gameName=action==='reset' ? window.prompt('Enter the exact game name.') : undefined;
            if (action==='reset' && gameName!==panel.dataset.gameName) throw new Error('Game name did not match.');
            if (!window.confirm('Apply this operation to ' + panel.dataset.gameName + '?\n' + JSON.stringify(values))) return;
            const response=await sessionRequest('/admin/games/'+panel.dataset.id+'/control',{method:'POST',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({...values,action,gameName,
                    confirmRound:Number(panel.dataset.round),revision:Number(panel.dataset.revision),reason:form.elements.reason.value,confirm:true})});
            if (!response.ok) throw new Error(await response.text());
            location.reload();
        } catch(error) { status.textContent=error.message; }
    };
}
