(async () => {
    const status = document.querySelector('#admin-status');
    const search = document.querySelector('#admin-game-search');
    const container = document.querySelector('#gamesTable');
    const make = (tag,text) => { const node=document.createElement(tag);node.textContent=text;return node; };
    try {
        const response=await fetch('/game/all');
        if(!response.ok)throw new Error('Could not load games.');
        const games=await response.json();
        function open(game,text,path) {
            const link=make('a',text);
            link.className='shell-button';
            link.href=path+game._id;
            return link;
        }
        function operation(text,prompt,run) {
            const button=make('button',text);
            button.type='button';
            button.onclick=async()=>{
                if(!window.confirm(prompt))return;
                button.disabled=true;
                try{await run();}
                catch(error){status.textContent=error.message;button.disabled=false;}
            };
            return button;
        }
        function card(game){
            const row=make('article','');
            row.className='shell-game';
            const info=make('div','');
            info.append(make('h3',game.name),make('p', (game.mode||'Legacy')+' · '+(game.status||(game.hasStarted?'Started':'Lobby'))
                +(game.participantCount===undefined?'':' · '+game.participantCount+' participants')+(game.hasStarted&&game.round!==undefined?' · R'+game.round:'')));
            let control;
            if(game.controller)control=open(game,'Open sandbox','/play?game=');
            else if(game.participating)control=open(game,'Play','/play?game=');
            else if(game.observing)control=open(game,'Observe','/admin/games/');
            else if(game.ruleset==='bop-002')control=operation('Enter as observer','Enter as an observer? You will be unable to join as a participant.',async()=>{
                const result=await sessionRequest('/admin/games/'+game._id+'/observe',{method:'POST'});
                if(!result.ok)throw new Error(await result.text());
                window.location.assign('/admin/games/'+game._id);
            });
            else control=operation('Delete legacy game','Permanently delete this legacy game?',async()=>{
                const result=await sessionRequest('/game/'+game._id,{
                    method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:true})
                });
                if(!result.ok)throw new Error(await result.text());
                location.reload();
            });
            row.append(info,control);
            if (game.ruleset === 'bop-002') {
                row.append(open(game,'Game Administration','/admin/games/'));
                if (['lobby','active','paused'].includes(game.status)) row.append(operation('Shut down campaign','Terminate this campaign and keep its history?',async()=>{
                    const reason = window.prompt('Reason for shutdown');
                    if (!reason?.trim()) return;
                    const gameName = window.prompt('Enter the exact game name.');
                    if (gameName!==game.name) throw new Error('Game name did not match.');
                    const result = await sessionRequest('/admin/games/'+game._id+'/control',{method:'POST',
                        headers:{'Content-Type':'application/json'},
                        body:JSON.stringify({action:'terminate',revision:game.revision,confirm:true,reason,gameName})});
                    if (!result.ok) throw new Error(await result.text());
                    location.reload();
                }));
            }
            return row;
        }
        function render() {
            const query=search.value.trim().toLowerCase();
            const items=games.filter(game=>game.name.toLowerCase().includes(query)).map(card);
            container.replaceChildren(...(items.length?items:[make('p','No matching games.')]));
        }
        search.oninput=render;
        render();
    } catch(error){status.textContent=error.message;}
})();
