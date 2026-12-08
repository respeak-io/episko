// Day or night: follows the OS until you pick one, then remembers your pick.
(function(){
  var b=document.getElementById('themeBtn'), root=document.documentElement, mq=matchMedia('(prefers-color-scheme: dark)');
  function dark(){ var t=root.getAttribute('data-theme'); return t?t==='dark':mq.matches }
  function label(){ b.setAttribute('aria-label','Switch to '+(dark()?'light':'dark')+' mode'); b.title=b.getAttribute('aria-label') }
  b.addEventListener('click',function(){
    var t=dark()?'light':'dark'; root.setAttribute('data-theme',t);
    try{ localStorage.setItem('episko-theme',t) }catch(e){}
    label();
  });
  if(mq.addEventListener) mq.addEventListener('change',label);
  label();
})();
// The logo's little agent, drawn as pixel rects; page scripts reuse both through window.episko.
(function(){
  var AGENT=[".....s.....","...bbbbb...","..bbbbbbb..",".bbbbbbbbb.",".bbbbbbbbb.",".bbddbddbb.",".bbddbddbb.",".bbbbbbbbb.",".bbbbbbbbb.","..bbbbbbb..","..bbbbbbb..","...bb.bb..."];
  function svg(rows,pal){
    var r='';
    rows.forEach(function(row,y){for(var x=0;x<row.length;x++){var c=pal[row[x]];if(c)r+='<rect x="'+x+'" y="'+y+'" width="1" height="1" style="fill:'+c+'"/>'}});
    return '<svg viewBox="0 0 '+rows[0].length+' '+rows.length+'" shape-rendering="crispEdges" aria-hidden="true">'+r+'</svg>';
  }
  var logo=document.getElementById('logo');
  if(logo) logo.innerHTML=svg(AGENT,{b:'var(--accent)',d:'var(--bg)',s:'var(--accent)'}).replace(/^<svg[^>]*>|<\/svg>$/g,'');
  window.episko={svg:svg,AGENT:AGENT};
})();
