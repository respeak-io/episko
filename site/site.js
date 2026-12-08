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
// A feature page's header scene: each [data-sp] is one pixel sprite, sized in scene units by --w.
(function(){
  var svg=window.episko.svg, A={d:'#171320',s:'#f0ecf8'};
  var WOOD={k:'#6b4a2e',w:'#a8875a',n:'#e6c48c'}, BOX={g:'#5b6170',s:'#1b1f2a',k:'#3d4250',d:'#2b2f3a',l:'#37c98b',a:'#f26d6d'};
  var FENCE=[".k......k......k.",".k......k......k.","wkwwwwwwkw.....kw","wkwwwwwwkww....kw",".k......k.ww...k.",".k......k..ww..k.","wkwwwwwwkwwwwwwkw","wkwwwwwwkwwwwwwkw",".k......k......k.",".k......k......k."];
  var FENCE_OK=FENCE.slice(); FENCE_OK.splice(2,4,"wkwwwwwwknnnnnnkw","wkwwwwwwknnnnnnkw",".k......k......k.",".k......k......k.");
  var FENCE_W=FENCE.slice(); FENCE_W.splice(2,4,"wkwwwwwwkwwwwwwkw","wkwwwwwwkwwwwwwkw",".k......k......k.",".k......k......k.");
  var MB={b:'#8e9bc4',d:'#262a3a',k:'#8a6a44',r:'#e5484d'};
  var SP={
    agent:[window.episko.AGENT,{b:'#a78bfa',d:A.d,s:A.s}],
    shep:[["..........kk.",".........k..k",".........k...","...hhhhh.k...","..hhhhhhhk...","...sssss.k...","...sssss.k...","..rrrrrrrk...","..rrrrrrr.k..",".rrrrrrrrr.k.",".rrrrrrrrr...","rrrrrrrrrrr..","rrrrrrrrrrr..",".rrrrrrrrr...",".rrrrrrrrr...","..rr...rr...."],{h:'#4b5563',s:'#e6d3b3',r:'var(--accent)',k:'#b08d57'}],
    fire:[["....f....","....f..f.","...fyf.f.","..ffyff..",".ffyyyff.",".fyywyyf.","ffywwwyff","fyywwwyyf",".fyywyyf.","..fffff.."],{f:'#e8742c',y:'#f6c34a',w:'#fff4c2'}],
    logs:[["kk.........kk",".kkkk...kkkk.","...kkkkkkk...",".kkkk...kkkk."],{k:'#7a5232'}],
    smoke:[["..g....",".ggg.g.","..g.ggg","....g..","..g....",".ggg..."],{g:'#a3a8a5'}],
    mbup:[["..........krr","..........krr","..........k..","..bbbbbbb.k..",".bbbbbbbbbk..",".bdddddddbk..",".bbbbbbbbbk..",".bbbbbbbbb...",".bbbbbbbbb...","....kkk......","....kkk......","....kkk......","...kkkkk....."],MB],
    mbdn:[[".............",".............",".............","..bbbbbbb....",".bbbbbbbbb...",".bdddddddb...",".bbbbbbbbbkkk",".bbbbbbbbb.rr",".bbbbbbbbb.rr","....kkk......","....kkk......","....kkk......","...kkkkk....."],MB],
    fence:[FENCE,WOOD], fenceok:[FENCE_OK,WOOD], fencew:[FENCE_W,WOOD],
    flower:[[".p.","pcp",".p.",".g.",".g."],{p:'#e98fb0',c:'#e0a44a',g:'#5d7a4a'}],
    lens:[[".ggg...","g...g..","g...g..","g...g..",".ggg...","....kk.",".....kk"],{g:'#3d4250',k:'#8a6a44'}],
    laptop:[["..ggggggggggggg..","..gsssssssssssg..","..gsssssssssssg..","..gsssssssssssg..","..gsssssssssssg..","..gsssssssssssg..","..ggggggggggggg..","kkkkkkkkkkkkkkkkk",".kkkkkkkkkkkkkkk."],BOX],
    monitor:[["ggggggggggggggggggg","gsssssssssssssssssg","gsssssssssssssssssg","gsssssssssssssssssg","gsssssssssssssssssg","gsssssssssssssssssg","gsssssssssssssssssg","gsssssssssssssssssg","gsssssssssssssssssg","ggggggggggggggggggg",".......ggggg.......","........ggg........","......kkkkkkk......"],BOX],
    server:[["....a....","....k....","ggggggggg","gdddddldg","ggggggggg","gdddddldg","ggggggggg","gdddddldg","ggggggggg","gdddddldg","ggggggggg"],BOX]
  };
  [].forEach.call(document.querySelectorAll('[data-sp]'),function(el){
    var s=SP[el.getAttribute('data-sp')], pal={}, k;
    if(!s) return;
    for(k in s[1]) pal[k]=s[1][k];
    if(el.getAttribute('data-c')) pal.b=el.getAttribute('data-c');
    el.innerHTML=svg(s[0],pal);
    el.style.setProperty('--w',s[0][0].length*(+el.getAttribute('data-s')||1));
  });
  // Stepped hills behind the header, the landing's pasture in small.
  [].forEach.call(document.querySelectorAll('.ph-hills'),function(el,i){
    var w=240, out='', seed=+el.getAttribute('data-seed')||i+2;
    [[16,'var(--hill-2)',7],[26,'var(--hill)',0]].forEach(function(L){
      var pts='0,64';
      for(var x=0;x<w;x+=6){
        var y=Math.round((64-L[0]-9*Math.sin((x+seed*40+L[2]*11)/26)-5*Math.sin((x+L[2]*7)/9+seed))/3)*3;
        pts+=' '+x+','+y+' '+(x+6)+','+y;
      }
      out+='<polygon points="'+pts+' '+w+',64" style="fill:'+L[1]+'"/>';
    });
    el.innerHTML='<svg viewBox="0 0 240 64" preserveAspectRatio="none" shape-rendering="crispEdges" aria-hidden="true">'+out+'</svg>';
  });
})();
