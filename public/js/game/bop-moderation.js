const campaignModeration = (() => {
    const post = (path,body) => sessionRequest('/admin/security/'+path,{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const verificationMessage = 'Verify your password before changing accounts.';

    function open({heading,target,portrait,initial,name,button,path,payload,refresh}) {
        const dialog = document.createElement('dialog');
        dialog.className = 'moderation-dialog';
        const add = (parent,tag,value) => {
            const node = document.createElement(tag);
            node.textContent = value || '';
            parent.append(node);
            return node;
        };
        const title = add(dialog,'h2',heading);
        title.id = 'moderation-title';
        dialog.setAttribute('aria-labelledby', title.id);
        for (const line of target) add(dialog,'p',line);
        if (portrait) {
            const image = add(dialog,'img');
            image.src = portrait;
            image.alt = 'Portrait being reviewed';
            image.width = image.height = 56;
            image.onerror = () => image.replaceWith(document.createTextNode(initial || '?'));
        }
        const verify = add(dialog,'form');
        verify.hidden = true;
        const password = add(add(verify,'label','Administrator password '),'input');
        password.type = 'password';
        password.autocomplete = 'current-password';
        password.required = true;
        add(verify,'button','Verify password');
        const confirm = add(dialog,'form');
        confirm.hidden = true;
        const newName = name === undefined ? undefined : add(add(confirm,'label','New display name '),'input');
        if (newName) {
            newName.required = true;
            newName.maxLength = 80;
            newName.value = name;
        }
        const apply = add(confirm,'button',button);
        const close = add(dialog,'button','Close');
        close.type = 'button';
        close.onclick = () => dialog.close();
        const status = add(dialog,'p','Checking administrator verification…');
        status.setAttribute('role','status');
        let busy = false;
        let committed = false;
        function setup(verified) {
            verify.hidden = verified;
            confirm.hidden = !verified;
            status.textContent = verified ? '' : verificationMessage;
            (verified ? newName || apply : password).focus();
        }
        verify.onsubmit = async event => {
            event.preventDefault();
            if (busy) return;
            busy = true;
            try {
                const response = await post('reauthenticate',{password:password.value});
                if (!response.ok) throw new Error(await response.text());
                setup(true);
            } catch (error) { status.textContent = error.message; }
            finally { password.value = ''; busy = false; }
        };
        confirm.onsubmit = async event => {
            event.preventDefault();
            if (busy || committed) return;
            busy = true;
            try {
                const response = await post(path,{...payload(newName?.value),confirm:true});
                if (!response.ok) {
                    const message = await response.text();
                    if (response.status===403 && message===verificationMessage) { setup(false); return; }
                    if (response.status===409 || response.status===404) confirm.hidden = true;
                    throw new Error(message);
                }
                const result = await response.json();
                committed = true;
                confirm.hidden = true;
                status.textContent = result.outcome === 'alreadyAbsent' ? 'The portrait was already absent.'
                    : result.outcome === 'removed' ? 'Portrait removed.' : 'Player name moderation saved.';
                await refresh(result);
            } catch (error) {
                status.textContent = committed ? status.textContent + ' Refresh the page to see the change.' : error.message;
            } finally { busy = false; }
        };
        dialog.addEventListener('close',()=>dialog.remove());
        document.body.append(dialog);
        dialog.showModal();
        fetch('/admin/security/verification').then(async response=>{
            if (!response.ok) throw new Error(await response.text());
            if (dialog.open) setup((await response.json()).verified);
        }).catch(error=>{status.textContent=error.message;});
    }

    function nameButton(membership, refresh, operation='rename') {
        const button = document.createElement('button');
        button.type = 'button';
        const label = operation==='rename' ? 'Rename player' : 'Release name lock';
        button.textContent = label;
        button.onclick = () => {
            const game = typeof membership==='function' ? membership() : membership;
            open({heading:label,target:[game.name+' · '+game.status,'Current name: '+game.displayName],
                name:operation==='rename' ? game.displayName : undefined,
                button:operation==='rename' ? 'Confirm rename' : 'Confirm release',
                path:'games/'+game.id+'/players/'+game.actorId+'/name',
                payload:name=>({operation,expectedName:game.displayName,revision:game.revision,...(operation==='rename' ? {name} : {})}),refresh});
        };
        return button;
    }
    return { open, nameButton };
})();
