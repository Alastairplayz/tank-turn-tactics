(() => {
    const dialog = document.querySelector('[data-profile-dialog]');
    if (!dialog) return;
    const open = document.querySelector('[data-profile-open]');
    const thumb = open.querySelector('[data-profile-thumb]');
    const get = key => dialog.querySelector('[data-profile-' + key + ']');
    const file = get('file');
    const preview = get('preview');
    const status = get('status');
    const save = get('upload');
    const remove = get('remove');
    let current;
    let initial = 'Y';
    let objectUrl;
    let busy = false;

    function image(container, src) {
        container.textContent = initial;
        if (!src) return;
        const node = document.createElement('img');
        node.src = src;
        node.alt = '';
        node.onerror = () => node.remove();
        container.replaceChildren(node);
    }

    function draw() {
        image(thumb,current);
        image(preview,objectUrl || current);
        save.disabled = busy || !objectUrl;
        remove.disabled = busy || !current;
        file.disabled = busy;
    }

    async function update() {
        const response = await fetch('/user/portrait');
        if (!response.ok) throw new Error('Could not load your account portrait.');
        const profile = await response.json();
        current = profile.url;
        initial = profile.initial;
        draw();
    }

    function clearFile() {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
        file.value = '';
    }

    open.onclick = () => {
        dialog.showModal();
        draw();
        update().catch(error => { status.textContent = error.message; });
    };
    get('close').onclick = () => dialog.close();
    dialog.addEventListener('close',() => {
        clearFile();
        status.textContent = '';
        draw();
        open.focus();
    });
    file.onchange = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
        const selected = file.files[0];
        status.textContent = '';
        if (selected && (!['image/png','image/jpeg','image/webp'].includes(selected.type) || selected.size > 2 * 1024 * 1024)) {
            status.textContent = 'Choose a PNG, JPEG or WebP up to 2 MiB.';
            file.value = '';
        } else if (selected) objectUrl = URL.createObjectURL(selected);
        draw();
    };

    async function submit(method) {
        if (busy || method === 'PUT' && !objectUrl) return;
        if (method === 'DELETE' && !confirm('Remove your account portrait?')) return;
        busy = true;
        const selected = file.files[0];
        status.textContent = 'Saving…';
        draw();
        try {
            const response = await sessionRequest('/user/portrait',{ method,
                ...(method === 'PUT' ? { body:selected, headers:{ 'Content-Type':selected.type } } : {}) });
            if (!response.ok) throw new Error(await response.text());
            clearFile();
            await update();
            status.textContent = method === 'PUT' ? 'Portrait saved.' : 'Portrait removed.';
            window.dispatchEvent(new Event('bop-portrait-change'));
        } catch (error) { status.textContent = error.message; }
        finally { busy = false; draw(); }
    }
    save.onclick = () => submit('PUT');
    remove.onclick = () => submit('DELETE');
    window.addEventListener('bop-self-portrait-refresh',()=>update().catch(()=>{}));
    update().catch(() => draw());
})();
