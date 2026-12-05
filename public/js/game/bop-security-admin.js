(() => {
    const e = id => document.getElementById(id);
    let page = 1;
    let registration;
    const feedback = text => { e('accounts-feedback').textContent = text; };
    const add = (parent,tag,text) => {
        const node = document.createElement(tag);
        node.textContent = text;
        parent.append(node);
        return node;
    };
    async function post(path,body) {
        const response = await sessionRequest('/admin/security/'+path,{method:'POST',
            headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        if (!response.ok) throw new Error(await response.text());
    }
    async function change(path,body,confirmation) {
        const reason = window.prompt('Reason for this change');
        if (!reason?.trim() || !window.confirm(confirmation)) return;
        try { await post(path,{...body,reason,confirm:true}); await refresh(); feedback('Change recorded.'); }
        catch (error) { feedback(error.message); }
    }
    async function refresh() {
        const filters = new URLSearchParams(new FormData(e('account-filters')));
        filters.set('page',page);
        const response = await fetch('/admin/security/accounts?'+filters);
        if (!response.ok) throw new Error(await response.text());
        const result = await response.json();
        const counts = e('account-counts');
        counts.replaceChildren();
        const labels = {total:'Total registered',enabled:'Enabled',suspended:'Currently suspended',banned:'Banned',admins:'Administrators',
            created7:'Registered in the last 7 days',created30:'Registered in the last 30 days',activeCampaignAccounts:'Distinct accounts in active BOP campaigns'};
        for (const [field,value] of Object.entries(result.counts)) { add(counts,'dt',labels[field]); add(counts,'dd',value); }
        e('accounts-asof').textContent = 'As of ' + new Date(result.asOf).toLocaleString();
        e('accounts-page').textContent = 'Page ' + page + ' · ' + result.matched + ' matching accounts';
        e('accounts-prev').disabled = page===1;
        e('accounts-next').disabled = page*result.limit>=result.matched;
        registration = result.registrationEnabled;
        e('registration-status').textContent = registration ? 'Registration is open.' : 'Registration is closed.';
        const list = e('accounts-list');
        list.replaceChildren();
        for (const account of result.accounts) {
            const row = add(list,'article','');
            add(row,'h3',account.email);
            if (account.portrait) {
                const image=document.createElement('img');
                image.alt='';
                image.width=image.height=36;
                image.src=account.portrait;
                row.append(image);
            }
            add(row,'p',account.id + ' · ' + account.status + (account.admin ? ' · Administrator' : '') + ' · '
                + account.campaigns.active + ' active of ' + account.campaigns.total + ' joined BOP campaigns');
            add(row,'p','Created ' + new Date(account.createdAt).toLocaleString() + ' · Last sign-in '
                + (account.lastLoginAt ? new Date(account.lastLoginAt).toLocaleString() : 'Unknown'));
            if (account.status === 'suspended') add(row,'p','Suspended until ' + new Date(account.suspendedUntil).toLocaleString());
            const links=add(row,'ul','');
            add(row,'button','Show campaigns').onclick=async()=>{
                try {
                    const response=await fetch('/admin/security/accounts/'+account.id+'/games');
                    if (!response.ok) throw new Error(await response.text());
                    const games=await response.json();
                    links.replaceChildren();
                    for (const game of games) {
                        const link=add(add(links,'li',''),'a',game.name+' · '+game.status);
                        link.href='/admin/games/'+game.id;
                    }
                } catch(error) { feedback(error.message); }
            };
            if (account.admin) continue;
            for (const [action,label] of [['suspend','Suspend'],['ban','Ban'],['enable','Restore access'],
                ['revoke','Revoke sessions'],['removePortrait','Remove portrait']]) {
                add(row,'button',label).onclick = () => {
                    const body = {action};
                    if (action === 'suspend') {
                        const hours = Number(window.prompt('Suspend for how many whole hours?','24'));
                        if (!Number.isInteger(hours) || hours<1 || hours>8784) return feedback('Enter a duration within one year.');
                        body.until = new Date(Date.now()+hours*3600000).toISOString();
                    }
                    change('accounts/'+account.id,body,label + ' for ' + account.email + '?');
                };
            }
        }
    }
    const load = () => refresh().catch(error=>feedback(error.message));
    e('accounts-prev').onclick = () => { page--; load(); };
    e('accounts-next').onclick = () => { page++; load(); };
    e('account-filters').onsubmit = event => { event.preventDefault(); page=1; load(); };
    e('registration-toggle').onclick = () => change('registration',{enabled:!registration},registration?'Close registration?':'Open registration?');
    e('account-reauth').onsubmit = async event => {
        event.preventDefault();
        const field = event.currentTarget.elements.password;
        try { await post('reauthenticate',{password:field.value}); feedback('Verified for five minutes.'); }
        catch (error) { feedback(error.message); }
        finally { field.value=''; }
    };
    load();
})();
