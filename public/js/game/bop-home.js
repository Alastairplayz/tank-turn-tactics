(() => {
    const e=id=>document.getElementById(id);
    let games=JSON.parse(e('my-games-data').textContent);
    const label = mode=>({standard:'Standard',custom:'Custom',sandbox:'Sandbox',legacy:'Legacy'})[mode] || 'Standard';
    const group = game => game.mode==='sandbox'?'sandbox': game.status==='finished'
        || game.hasStarted && game.ruleset==='legacy' && game.players.filter(p=>p.alive).length<=1?'finished':game.hasStarted?'active':'lobby';
    const title = { active:'Active games', lobby:'Lobbies', sandbox:'Sandboxes', finished:'Completed games' };
    const make = (type,text) => { const node=document.createElement(type);node.textContent=text;return node; };
    function card(game) {
        const category=group(game);
        const row=make('article','');row.className='shell-game';
        const info=make('div','');
        info.append(make('h3',game.name));
        const status = game.hasStarted ? game.status || (category==='finished'?'Finished':'Active') : 'Lobby';
        info.append(make('p',label(game.mode)+' · '+status+' · '+game.players.length+' participants'
            +(game.hasStarted && game.round!==undefined?' · R'+game.round:'')
            +(game.clockMode==='manual'?' · Manual clock':game.nextRoundAt?' · Next '+new Date(game.nextRoundAt).toLocaleString():'')));
        const controls=make('div','');controls.className='mode-buttons';
        const opening=make('a',game.controller?'Open sandbox':game.observing?'Observe':category==='finished'?'Review'
            :game.mode==='sandbox'?'Open sandbox':!game.hasStarted?'Enter lobby':'Resume');
        opening.className='shell-button';
        opening.href=game.observing&&!game.controller?'/admin/games/'+game._id:'/play?game='+game._id;
        controls.append(opening);
        if(game.inviteCode){
            const copy=make('button','Copy invite');copy.type='button';
            copy.onclick=async()=>{
                const link=new URL('/join?game='+game.inviteCode,location.origin).href;
                try{await navigator.clipboard.writeText(link);e('games-feedback').textContent='Invitation copied for '+game.name+'.';}
                catch(error){window.prompt('Copy invitation link',link);}
            };
            controls.append(copy);
        }
        row.append(info,controls);return row;
    }
    function render(){
        const query=e('games-search').value.trim().toLowerCase(), filter=e('games-filter').value;
        const sections=Object.entries(title).flatMap(([key,name])=>{
            if(filter&&filter!==key)return [];
            const items=games.filter(game=>group(game)===key&&game.name.toLowerCase().includes(query));
            if(!items.length)return [];
            const section=make('section','');
            section.append(make('h2',name+' ('+items.length+')'),...items.map(card));
            return [section];
        });
        e('my-games').replaceChildren(...(sections.length?sections:[make('p',query||filter?'No games match these filters.':'Create a game or join by invitation to get started.')]));
    }
    e('games-search').oninput=e('games-filter').onchange=render;
    e('games-refresh').onclick=async()=>{
        const button=e('games-refresh');button.disabled=true;e('games-feedback').textContent='Refreshing games…';
        try{
            const response=await fetch('/game/user');if(!response.ok)throw new Error('Could not refresh games.');
            games=await response.json();render();e('games-feedback').textContent='Game list updated.';
        }catch(error){e('games-feedback').textContent=error.message;}
        finally{button.disabled=false;}
    };
    render();
})();
