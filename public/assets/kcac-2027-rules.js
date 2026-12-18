// 2027 KCAC §§6–8, appendices 1–4. Shared by the offline-capable form and Pages.
(function (root) {
  'use strict';
  const fields = {
    pattern: [
      ['finish','패턴 완성도',2,'리프의 흐름과 형태, 줄기 연결, 받침부와 끝마감','로제타'],
      ['balance','패턴 균형',1,'상하 비례, 좌우 대칭, 리프 간격과 중심축','로제타'],
      ['surface','표면 품질',1,'표면의 균일함, 큰 기포와 얼룩 여부','로제타'],
      ['position','패턴 위치 및 비율',1,'잔 중심과의 거리, 패턴 크기와 여백','로제타'],
      ['clarity','패턴 선명도',1,'리프 경계와 선의 분리, 대비와 번짐','로제타']
    ],
    sensory: [
      ['taste','맛의 균형',2,'커피와 오트의 조화, 단맛·산미·쓴맛과 여운','센서리'],
      ['texture','질감 및 촉감',1,'메뉴에 맞는 밀도, 거품의 균일함과 입안의 촉감','센서리'],
      ['menu','메뉴 설계',1,'원두 선택과 배합·온도·질감을 정한 이유','화이트커피 프레젠테이션'],
      ['match','설명과의 일치도',1,'설명한 향미와 질감이 실제 음료와 일치하는가','화이트커피 프레젠테이션']
    ],
    head: [
      ['finish','패턴 완성도',2,'전체 구조, 세부 형태와 연결, 끝마감','창작 패턴'],
      ['expression','패턴 표현력',2,'선과 면의 구성, 세부 묘사와 표현 대상의 특징','창작 패턴'],
      ['clarity','패턴 선명도·표면 품질',1,'선의 분리와 대비, 기포·번짐과 표면의 균일함','창작 패턴'],
      ['balance','패턴 균형',1,'의도한 구도에 맞는 배치와 여백, 시각적 안정성','창작 패턴'],
      ['flow','전체 진행과 전달',1,'설명과 제공 시점, 두 과제 사이의 전환','종합 프레젠테이션'],
      ['theme','주제 및 표현 의도',1,'주제와 표현 의도의 구체성, 실제 패턴과의 연결','종합 프레젠테이션'],
      ['tech','기술적 수행',1,'추출·스티밍·패턴 제작과 장비 조작, 제공 과정','테크니컬'],
      ['clean','청결',1,'작업대와 도구의 위생, 잔의 청결','테크니컬']
    ]
  };
  const roles={head:'헤드',pattern1:'패턴 ①',pattern2:'패턴 ②',sensory1:'센서리 ①',sensory2:'센서리 ②'};
  const required=round=>round==='예선'?['pattern1','pattern2','head']:['sensory1','sensory2','head'];
  const sheet=(round,seat)=>round==='예선'?'pattern':seat==='head'?'head':'sensory';
  const max=(round,seat)=>round==='예선'?30:seat==='head'?50:25;
  const needs=['잔 확인','화이트커피 2잔 먼저 제출','각 100 mL 이상','동일 메뉴·레시피','창작 1잔 제출','지정 재료 준수','착색 없음'];
  const checkTaste=['어메이징 오트 바리스타 확인','두 잔 모두 100 mL 이상 확인 후 시음'];
  const violations={
    예선:['로제타 미수행','우유·제조 기법 위반','시작 순서 위반','영상 편집·교체·수정','금지 재료','부정행위','기타'],
    결선:['화이트커피 미제출','창작 미제출','100 mL 미만','재료·레시피 위반','착색','패턴 미수행','부정행위','기타']
  };
  const notes={
    pattern:[],
    head:['화이트커피 메뉴명','작품명','전체 진행과 전달','창작 주제와 표현 의도'],
    sensory:['메뉴명','선택 원두','에스프레소 : 오트 : 폼','원두 선택과 메뉴 설계','예상 향미와 질감']
  };
  const assert=(ok,msg)=>{if(!ok)throw new Error(msg);};
  // Truncate instead of rounding at x:00.09, x:30.09 and x:59.99.
  function clock(min,sec){
    const m=String(min??'').trim(),s=String(sec??'').trim();
    assert(/^\d{1,2}$/.test(m)&&/^\d{1,2}([.,]\d+)?$/.test(s)&&parseFloat(s)<60,'시연 시간을 분과 초로 입력해주세요. 초는 60 미만입니다.');
    const [whole,frac='']=s.split(/[.,]/);
    const ticks=Number(m)*600+Number(whole)*10+Number(frac[0]||0);
    assert(ticks>0,'시연 시간은 0초보다 길어야 합니다.');
    return ticks;
  }
  const timeText=ticks=>Math.floor(ticks/600)+'분 '+String(Math.floor(ticks/10)%60).padStart(2,'0')+'.'+ticks%10+'초';
  function penalties(round,ticks,pairs){
    const prelim=round==='예선',over=ticks-(prelim?3000:6000);
    return {timeDQ:over>=600,timePenalty:over<=0||over>=600?0:(over<=300?1:2)*(prelim?2:3),
      pairPenalty:!prelim||pairs>=4?0:pairs===3?6:9};
  }
  function points(kind,key,value) {
    // '미수행' is a deliberate action. Blank/zero must not silently become a score.
    if(value==='미수행'&&kind!=='sensory')return 0;
    assert(typeof value==='number'&&value>=1&&value<=5&&Number.isInteger(value*5),
      fields[kind].find(f=>f[0]===key)[1]+' 점수를 1~5점, 0.2점 단위로 선택해주세요.');
    return value*5;
  }
  root.KCAC27Rules=Object.freeze({fields,roles,required,sheet,max,needs,checkTaste,violations,notes,clock,timeText,penalties,points});
})(globalThis);
