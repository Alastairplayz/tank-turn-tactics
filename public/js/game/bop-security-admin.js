(() => {
    const e = id => document.getElementById(id);
    let page = 1;
    let refreshId = 0;
    const expanded = new Map();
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
        const requestId = ++refreshId;
        const filters = new URLSearchParams(new FormData(e('account-filters')));
        filters.set('page',page);
        const response = await fetch('/admin/security/accounts?'+filters);
        if (!response.ok) throw new Error(await response.text());
        const result = await response.json();
        if (requestId !== refreshId) return;
        const counts = e('account-counts');
        counts.replaceChildren();
        const labels = {total:'Total registered',enabled:'Enabled',suspended:'Currently suspended',banned:'Banned',admins:'Administrators',
            created7:'Registered in the last 7 days',created30:'Registered in the last 30 days',activeCampaignAccounts:'Distinct accounts in active BOP campaigns'};
        for (const [field,value] of Object.entries(result.counts)) { add(counts,'dt',labels[field]); add(counts,'dd',value); }
        e('accounts-asof').textContent = 'As of ' + new Date(result.asOf).toLocaleString();
        e('accounts-page').textContent = 'Page ' + page + ' · ' + result.matched + ' matching accounts';
        e('accounts-prev').disabled = page===1;
        e('accounts-next').disabled = page*result.limit>=result.matched;
        const list = e('accounts-list');
        list.replaceChildren();
        for (const account of result.accounts) {
            const row = add(list,'article','');
            add(row,'h3',account.email);
            const initial = (account.campaigns.preview[0]?.displayName || account.email)[0].toUpperCase();
            if (account.portrait) {
                const image=document.createElement('img');
                image.alt='';
                image.width=image.height=36;
                image.src=account.portrait;
                image.onerror=()=>image.replaceWith(document.createTextNode(initial));
                row.append(image);
            } else add(row,'span',initial).className='moderation-initial';
            for (const membership of account.campaigns.preview) add(row,'p',membership.displayName+' · '+membership.name+' · '+membership.status);
            if (!account.campaigns.total) add(row,'p','This account has never joined a BOP campaign.');
            add(row,'p',account.id + ' · ' + account.status + (account.admin ? ' · Administrator' : '') + ' · '
                + account.campaigns.active + ' active of ' + account.campaigns.total + ' joined BOP campaigns');
            add(row,'p','Created ' + new Date(account.createdAt).toLocaleString() + ' · Last sign-in '
                + (account.lastLoginAt ? new Date(account.lastLoginAt).toLocaleString() : 'Unknown'));
            if (account.status === 'suspended') add(row,'p','Suspended until ' + new Date(account.suspendedUntil).toLocaleString());
            const campaigns=add(row,'div','');
            const show=add(row,'button','Show campaigns');
            async function showCampaigns(membershipPage) {
                const response=await fetch('/admin/security/accounts/'+account.id+'/games?page='+membershipPage);
                if (!response.ok) throw new Error(await response.text());
                const games=await response.json();
                expanded.set(account.id,membershipPage);
                campaigns.replaceChildren();
                for (const game of games) {
                    const item=add(campaigns,'p','');
                    const link=add(item,'a',game.name+' · '+game.status);
                    link.href='/admin/games/'+game.id;
                    add(item,'span',' · '+game.displayName);
                    if (!account.admin && ['lobby','active','paused'].includes(game.status)) {
                        item.append(campaignModeration.nameButton(game,refresh));
                        if (game.status==='lobby' && game.nameLocked) item.append(campaignModeration.nameButton(game,refresh,'release'));
                    }
                }
                const go = offset => showCampaigns(membershipPage+offset).catch(error=>feedback(error.message));
                if (membershipPage>1) add(campaigns,'button','Previous campaigns').onclick=()=>go(-1);
                if (membershipPage*25<account.campaigns.total) add(campaigns,'button','More campaigns').onclick=()=>go(1);
                show.textContent='Hide campaigns';
            }
            show.onclick=()=>{
                if (expanded.has(account.id)) {
                    expanded.delete(account.id);
                    campaigns.replaceChildren();
                    show.textContent='Show campaigns';
                } else showCampaigns(1).catch(error=>feedback(error.message));
            };
            if (expanded.has(account.id)) showCampaigns(expanded.get(account.id)).catch(error=>feedback(error.message));
            if (account.admin) continue;
            for (const [action,label] of [['suspend','Suspend'],['ban','Ban'],['enable','Restore access'],
                ['revoke','Revoke sessions']]) {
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
            if (account.portraitVersion) add(row,'button','Remove portrait').onclick=()=>campaignModeration.open({
                heading:'Remove portrait', target:[account.email,...account.campaigns.preview.map(item=>item.displayName+' · '+item.name)],
                portrait:account.portrait, initial, button:'Confirm portrait removal',path:'accounts/'+account.id,
                payload:()=>({action:'removePortrait',version:account.portraitVersion}),
                refresh:async result=>{ await refresh(); feedback(result.outcome==='removed' ? 'Portrait removed.' : 'The portrait was already absent.'); }
            });
        }
    }
    const load = () => refresh().catch(error=>feedback(error.message));
    e('accounts-prev').onclick = () => { page--; load(); };
    e('accounts-next').onclick = () => { page++; load(); };
    e('account-filters').onsubmit = event => { event.preventDefault(); page=1; load(); };
    e('account-reauth').onsubmit = async event => {
        event.preventDefault();
        const field = event.currentTarget.elements.password;
        try { await post('reauthenticate',{password:field.value}); feedback('Verified for five minutes.'); }
        catch (error) { feedback(error.message); }
        finally { field.value=''; }
    };
    load();
})();
