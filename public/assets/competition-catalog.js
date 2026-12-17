(function () {
  'use strict';
  var catalog = Object.freeze([
    {code:'KBC', label:'바리스타 챔피언십', name:'Korea Barista Championship', logo:'kbc.635a88067c9e.png'},
    {code:'KTCC', label:'팀 커핑 챔피언십', name:'Korea Team Cupping Championship', logo:'ktcc.c29d59851490.png'},
    {code:'MOC', label:'마스터 오브 커핑', name:'Master of Cupping', logo:'moc.af6a6bf043f7.png'},
    {code:'MOB', label:'마스터 오브 브루잉', name:'Master of Brewing', logo:'mob.e47166f20c3e.png'},
    {code:'KCR', label:'코리아 커피 로스팅', name:'Korea Coffee Roasting', logo:'kcr.5cb74ccbba71.png'},
    {code:'IKRC', paused:true, label:'이카와 로스팅 챔피언십', name:'IKAWA Korea Roasting Championship', logo:'ikrc.74e44d111296.png'},
    {code:'KCAC', preparing:true, label:'커피 아트 챔피언십', name:'Korea Coffee Art Championship', logo:'kcac.8fc71deb554e.png'}
  ].map(Object.freeze));
  function get(code) {
    var key=String(code||'').trim().toUpperCase();
    return catalog.find(function(c){return c.code===key;})||null;
  }
  function entry(code,mode) {
    var c=get(code);
    return c?'/assessment/?competition='+c.code+'&workspace='+(mode==='team'?'team':'judge'):'/assessment/';
  }
  // A paused competition keeps its historical records, formats and backup entries.
  function isListed(config){return !get(config.code)?.paused;}
  // A competition under revision has a visible place, but no current score sheet.
  function isReady(config){return isListed(config)&&!get(config.code)?.preparing;}
  window.KCLCompetitions=Object.freeze({all:catalog,get:get,entry:entry,isListed:isListed,isReady:isReady});
})();
