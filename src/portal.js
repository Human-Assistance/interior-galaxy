import React from 'react';
const {useState,useEffect}=React;
const h=React.createElement;

const STATUS={RECEIVED:'Received',REVIEWING:'In review',QUOTED:'Quotation ready',ACCEPTED:'Accepted',DECLINED:'Declined',FOLLOW_UP:'Connect later'};
const STEPS=['RECEIVED','REVIEWING','QUOTED','ACCEPTED'];
const fmtDate=d=>new Date(d).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'});
const initial=name=>(name||'C').trim().slice(0,1).toUpperCase();

function Badge({status}){const s=STATUS[status]?status:'RECEIVED';return h('span',{className:'pt-badge pt-badge-'+s.toLowerCase()},STATUS[s])}

function Stepper({status}){
  if(status==='DECLINED'||status==='FOLLOW_UP')return null;
  const at=Math.max(0,STEPS.indexOf(STATUS[status]?status:'RECEIVED'));
  return h('ol',{className:'pt-steps','aria-label':'Request progress'},...STEPS.map((s,i)=>h('li',{key:s,className:i<at?'done':i===at?'current':'','aria-current':i===at?'step':undefined},h('span',null,STATUS[s]))));
}

function Field({label,hint,full,children}){
  return h('label',{className:'pt-field'+(full?' pt-full':'')},h('span',null,label),children,hint&&h('small',null,hint));
}

function PasswordInput({name,autoComplete,min=8,placeholder}){
  const [show,setShow]=useState(false);
  return h('div',{className:'pt-pw'},
    h('input',{name,type:show?'text':'password',minLength:min,required:true,autoComplete,placeholder}),
    h('button',{type:'button','aria-pressed':show,onClick:()=>setShow(v=>!v)},show?'Hide':'Show'));
}

/* ---------- Sign in / Create account ---------- */
export function AuthScreen({api,url,wa,storage,setToken,setCustomer,setNotice}){
  const [mode,setMode]=useState('choice'),[portalType,setPortalType]=useState('customer'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [trackNumber,setTrackNumber]=useState(''),[trackEmail,setTrackEmail]=useState(''),[trackBusy,setTrackBusy]=useState(false),[trackError,setTrackError]=useState(''),[tracked,setTracked]=useState(null);
  const login=mode==='login';
  async function submit(ev){
    ev.preventDefault();if(busy)return;
    const f=Object.fromEntries(new FormData(ev.currentTarget));
    f.email=String(f.email||'').trim();
    setBusy(true);setError('');
    try{
      const d=await api(login?'/api/session/login':'/api/customer/register',{method:'POST',body:JSON.stringify(f)});
      if(portalType==='authority'&&d.role!=='admin')throw Error('This is not an authority account. Please use Customer Login.');
      if(portalType==='customer'&&d.role!=='customer')throw Error('Please use Authority Login for this account.');
      if(login&&d.role==='admin'){
        storage.setItem('ig_admin_token',d.token);
        window.location.href=url('/admin-modern/');
        return;
      }
      window.history.replaceState(null,'',window.location.pathname+window.location.search);
      storage.setItem('ig_customer_token',d.token);setToken(d.token);setCustomer(d.customer);
      setNotice(login?'Signed in.':'Your account is ready.');
    }catch(e){setError(e.message)}finally{setBusy(false)}
  }
  const switchMode=m=>{setMode(m);setError('')};
  async function track(ev){
    ev.preventDefault();if(trackBusy)return;setTrackBusy(true);setTrackError('');setTracked(null);
    try{const d=await api('/api/track-request',{method:'POST',body:JSON.stringify({quotationNumber:trackNumber.trim(),email:trackEmail.trim()})});setTracked(d.request)}
    catch(e){setTrackError(e.message)}finally{setTrackBusy(false)}
  }
  const card=(kind,icon,title,description,action)=>h('button',{type:'button',className:'pt-action-card',onClick:action},
    h('span',{className:'pt-action-icon','aria-hidden':'true'},icon),
    h('span',{className:'pt-action-copy'},h('b',null,title),h('small',null,description)),
    h('span',{className:'pt-action-arrow','aria-hidden':'true'},'→'));
  const back=h('button',{type:'button',className:'pt-back-link',onClick:()=>{switchMode(mode==='customer'?'choice':portalType==='customer'?'customer':'choice');setTracked(null);setTrackError('')}},'← Back');
  const statusText=s=>String(s||'Received').replace(/_/g,' ').toLowerCase().replace(/\b\w/g,c=>c.toUpperCase());
  return h('section',{className:'pt-scope pt-auth'},
    h('div',{className:'pt-auth-brand'},
      h('div',{className:'pt-auth-brand-inner'},
        h('img',{src:url('/logo.jpeg'),alt:'Interior Galaxy',className:'pt-auth-logo'}),
        h('h1',null,'Your space. Your project. Your Interior Galaxy.'),
        h('ul',null,
          h('li',null,'Connect with our design and project team'),
          h('li',null,'Keep quotations and conversations together'),
          h('li',null,'Follow the progress of your request')))),
    h('div',{className:'pt-auth-panel'},
      h('div',{className:'pt-auth-card'},
        mode==='choice'&&h(React.Fragment,null,
          h('h2',{className:'pt-choice-title'},'Choose your portal'),
          h('p',{className:'pt-sub'},'Select how you would like to continue.'),
          h('section',{className:'pt-admin-portals'},
            h('h3',{className:'pt-portal-section-title'},'ADMIN LOGIN'),
            h('p',{className:'pt-sub'},'Sign in to manage the main Interior Galaxy website and admin workspace.'),
            h('div',{className:'pt-action-grid'},
              card('authority','▣','Interior Galaxy Admin','Manage the main Interior Galaxy website',()=>{window.location.href=url('/admin-modern/')}),
              )),
          h('div',{className:'pt-customer-login'},
            h('h3',{className:'pt-portal-section-title'},'CUSTOMER'),
            h('div',{className:'pt-action-grid'},
              card('customer','♙','Customer','Sign in or create a customer account',()=>{setPortalType('customer');switchMode('customer')})))),
        mode==='customer'&&h(React.Fragment,null,
          back,
          h('div',{className:'pt-login-eyebrow'},'INTERIOR GALAXY · CUSTOMER PORTAL'),
          h('h2',null,'Customer account'),
          h('p',{className:'pt-sub'},'Choose one of the two options below.'),
          h('div',{className:'pt-action-grid'},
            card('customer-login','♙','Sign in','View your requests, quotations and messages',()=>switchMode('login')),
            card('customer-register','＋','Create account','Register a new customer account',()=>switchMode('register')))),
        (mode==='login'||mode==='register')&&h(React.Fragment,null,
          back,
          h('div',{className:'pt-login-eyebrow'},portalType==='authority'?'INTERIOR GALAXY · AUTHORITY PORTAL':'INTERIOR GALAXY · CUSTOMER PORTAL'),
          h('h2',null,portalType==='authority'?'Authority sign in':login?'Welcome back':'Create your account'),
          portalType==='customer'&&h('div',{className:'pt-tabs',role:'tablist'},
            h('button',{type:'button',role:'tab','aria-selected':login,className:login?'active':'',onClick:()=>switchMode('login')},'Sign in'),
            h('button',{type:'button',role:'tab','aria-selected':!login,className:!login?'active':'',onClick:()=>switchMode('register')},'Create account')),
          h('p',{className:'pt-sub'},portalType==='authority'?'Sign in with your authorised team credentials.':login?'Sign in to see your quotations and messages.':'Your details are saved, so the next request takes seconds.'),
          h('form',{className:'pt-form',onSubmit:submit},
            !login&&h(Field,{label:'Full name',full:true},h('input',{name:'name',required:true,minLength:2,autoComplete:'name'})),
            h(Field,{label:'Email address',full:true},h('input',{name:'email',type:'email',required:true,autoComplete:'email',inputMode:'email'})),
            !login&&h(Field,{label:'Mobile number',full:true},h('input',{name:'phone',type:'tel',required:true,minLength:7,autoComplete:'tel',inputMode:'tel'})),
            h(Field,{label:'Password',full:true,hint:login?undefined:'At least 8 characters'},h(PasswordInput,{name:'password',autoComplete:login?'current-password':'new-password',min:login?1:8})),
            !login&&h('details',{className:'pt-optional pt-full'},h('summary',null,'Add your address (optional)'),h('div',{className:'pt-form pt-nested'},
              h(Field,{label:'Street address',full:true},h('input',{name:'address',autoComplete:'street-address'})),
              h(Field,{label:'City'},h('input',{name:'city',autoComplete:'address-level2'})),
              h(Field,{label:'PIN code'},h('input',{name:'pincode',inputMode:'numeric',autoComplete:'postal-code'})))),
            error&&h('p',{className:'pt-error pt-full',role:'alert'},error),
            h('button',{className:'pt-btn pt-btn-primary pt-full',disabled:busy},busy?(login?'Signing in…':'Creating account…'):(login?'Sign in':'Create account')),
            portalType==='customer'&&login&&h('a',{className:'pt-link pt-full',href:'mailto:vassistances@gmail.com?subject=Interior%20Galaxy%20account%20password%20reset&body=Please%20help%20me%20reset%20the%20password%20for%20my%20customer%20account.'},'Forgot your password?'))),
        mode==='track'&&h(React.Fragment,null,
          back,h('div',{className:'pt-login-eyebrow'},'REQUEST TRACKING'),h('h2',null,'Track your request'),
          h('p',{className:'pt-sub'},'Enter the request number and the email address used when submitting it.'),
          h('form',{className:'pt-form',onSubmit:track},
            h(Field,{label:'Request number',full:true},h('input',{value:trackNumber,onChange:e=>setTrackNumber(e.target.value),required:true,placeholder:'e.g. IG-Q-XXXXXXXX',autoComplete:'off'})),
            h(Field,{label:'Email address',full:true},h('input',{type:'email',value:trackEmail,onChange:e=>setTrackEmail(e.target.value),required:true,placeholder:'Your registered email',autoComplete:'email'})),
            trackError&&h('p',{className:'pt-error pt-full',role:'alert'},trackError),
            h('button',{className:'pt-btn pt-btn-primary pt-full',disabled:trackBusy},trackBusy?'Checking request…':'Track request')),
          tracked&&h('div',{className:'pt-track-result','aria-live':'polite'},
            h('small',null,'REQUEST '+tracked.quotationNumber),h('b',null,statusText(tracked.status)),
            h('p',null,tracked.projectType||'Quotation request'),
            h('span',null,'Submitted '+new Date(tracked.createdAt).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})),
            tracked.reply&&h('p',null,tracked.reply))),
        null)));
}

/* ---------- Profile & password ---------- */
function ProfilePanel({customer,token,api,onSaved}){
  const [busy,setBusy]=useState(false),[msg,setMsg]=useState(null);
  async function save(ev){
    ev.preventDefault();setBusy(true);setMsg(null);
    const f=Object.fromEntries(new FormData(ev.currentTarget));
    try{const d=await api('/api/customer/me',{method:'PATCH',body:JSON.stringify(f)},token);onSaved(d.customer);setMsg({ok:true,text:'Details saved.'})}
    catch(e){setMsg({ok:false,text:e.message})}finally{setBusy(false)}
  }
  return h('section',{id:'customer-profile-details',className:'pt-card'},
    h('h2',null,'Contact and address'),
    h('p',{className:'pt-sub'},'Our team uses these details to reach you about your quotations.'),
    h('form',{className:'pt-form',onSubmit:save,key:customer.id||customer.email},
      h(Field,{label:'Full name'},h('input',{name:'name',defaultValue:customer.name,required:true,minLength:2})),
      h(Field,{label:'Mobile number'},h('input',{name:'phone',type:'tel',defaultValue:customer.phone||'',required:true,minLength:7})),
      h(Field,{label:'Email address',full:true,hint:'To change your email, contact our team.'},h('input',{value:customer.email,readOnly:true})),
      h(Field,{label:'Street address',full:true},h('input',{name:'address',defaultValue:customer.address||'',autoComplete:'street-address'})),
      h(Field,{label:'City'},h('input',{name:'city',defaultValue:customer.city||''})),
      h(Field,{label:'PIN code'},h('input',{name:'pincode',defaultValue:customer.pincode||'',inputMode:'numeric'})),
      msg&&h('p',{className:msg.ok?'pt-success pt-full':'pt-error pt-full',role:msg.ok?'status':'alert'},msg.text),
      h('div',{className:'pt-actions pt-full'},h('button',{className:'pt-btn pt-btn-primary',disabled:busy},busy?'Saving…':'Save changes'))));
}

function PasswordPanel({api,token}){
  const [busy,setBusy]=useState(false),[msg,setMsg]=useState(null);
  async function submit(ev){
    ev.preventDefault();const form=ev.currentTarget;
    const f=Object.fromEntries(new FormData(form));
    if(f.newPassword.length<8){setMsg({ok:false,text:'Use at least 8 characters for the new password.'});return}
    setBusy(true);setMsg(null);
    try{await api('/api/customer/change-password',{method:'POST',body:JSON.stringify({currentPassword:f.currentPassword,newPassword:f.newPassword})},token);form.reset();setMsg({ok:true,text:'Password updated.'})}
    catch(e){setMsg({ok:false,text:e.message})}finally{setBusy(false)}
  }
  return h('section',{id:'customer-password-settings',className:'pt-card'},
    h('h2',null,'Password'),
    h('p',{className:'pt-sub'},'Choose a password you do not use on other sites.'),
    h('form',{className:'pt-form',onSubmit:submit},
      h(Field,{label:'Current password'},h(PasswordInput,{name:'currentPassword',autoComplete:'current-password',min:1})),
      h(Field,{label:'New password',hint:'At least 8 characters'},h(PasswordInput,{name:'newPassword',autoComplete:'new-password'})),
      msg&&h('p',{className:msg.ok?'pt-success pt-full':'pt-error pt-full',role:msg.ok?'status':'alert'},msg.text),
      h('div',{className:'pt-actions pt-full'},h('button',{className:'pt-btn pt-btn-primary',disabled:busy},busy?'Updating…':'Update password'))));
}

/* ---------- Signed-in portal ---------- */
export function AccountPortal({customer,quotes,token,api,url,wa,storage,logout,setCustomer,setQuotes,deleteQuote,CustomerInbox,CustomerQuoteCard}){
  const [tab,setTab]=useState(()=>location.hash==='#profile'||location.hash==='#password'?'profile':'dashboard'),[openId,setOpenId]=useState(''),[expandedGroup,setExpandedGroup]=useState('requests');
  useEffect(()=>{const sync=()=>{if(location.hash==='#profile'||location.hash==='#password'){setTab('profile');setExpandedGroup('requests')}};window.addEventListener('hashchange',sync);sync();return()=>window.removeEventListener('hashchange',sync)},[]);
  const sorted=[...quotes].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt));
  const latest=sorted[0];
  const readMap=(()=>{try{return JSON.parse(storage.getItem('ig_inbox_read')||'{}')}catch{return {}}})();
  const unread=quotes.filter(q=>{
    const admin=(q.messages||[]).filter(m=>m.senderRole==='ADMIN');
    const stamp=admin.length?admin[admin.length-1].createdAt:q.adminReply?.preparedAt;
    return !!stamp&&new Date(stamp)>new Date(readMap[q.id]||0);
  }).length;
  const ready=quotes.filter(q=>q.status==='QUOTED').length;
  const hour=new Date().getHours();
  const greeting=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  const first=(customer.name||'there').split(' ')[0];
  const go=(t,id='')=>{setTab(t);setOpenId(id);setExpandedGroup('requests');window.scrollTo({top:0})};
  const navGroups=[{id:'requests',label:'My requests',icon:'▤',items:[['quotations','Quotations',quotes.length||null],['messages','Messages',unread||null]]}];
  const currentLabel=tab==='dashboard'?'Overview':tab==='quotations'?'Quotations':tab==='messages'?'Messages':'My account';

  const dashboard=h('div',{className:'pt-stack'},
    h('header',{className:'pt-head'},h('h1',null,greeting+', '+first),h('p',{className:'pt-sub'},quotes.length?'Here is where your requests stand.':'Request a quotation and our team will reply here.')),
    h('div',{className:'pt-stats'},
      h('button',{type:'button',className:'pt-stat',onClick:()=>go('quotations')},h('b',null,quotes.length),h('span',null,quotes.length===1?'Quotation request':'Quotation requests')),
      h('button',{type:'button',className:'pt-stat'+(ready?' attention':''),onClick:()=>go('quotations')},h('b',null,ready),h('span',null,'Ready to review')),
      h('button',{type:'button',className:'pt-stat'+(unread?' attention':''),onClick:()=>go('messages')},h('b',null,unread),h('span',null,'New messages'))),
    latest?h('section',{className:'pt-card'},
      h('div',{className:'pt-card-top'},h('div',null,h('h2',null,'Latest request'),h('p',{className:'pt-sub'},latest.quotationNumber+' · '+(latest.projectType||'Quotation')+' · '+fmtDate(latest.createdAt))),h(Badge,{status:latest.status})),
      h(Stepper,{status:latest.status}),
      h('div',{className:'pt-actions'},
        h('button',{className:'pt-btn pt-btn-primary',onClick:()=>go('quotations',latest.id)},latest.status==='QUOTED'?'Review quotation':'View details'),
        h('button',{className:'pt-btn pt-btn-ghost',onClick:()=>go('messages')},'Message our team')))
    :h('section',{className:'pt-card pt-empty'},h('h2',null,'No requests yet'),h('p',{className:'pt-sub'},'Tell us what you are planning. Most requests get a first reply within a working day.'),h('a',{className:'pt-btn pt-btn-primary',href:url('/quote.html')},'Request your first quotation')),
    h('section',{className:'pt-card pt-help'},h('div',null,h('h2',null,'Need something faster?'),h('p',{className:'pt-sub'},'Call or message us and we will help you directly.')),h('div',{className:'pt-actions'},h('a',{className:'pt-btn pt-btn-ghost',href:'tel:+918134954756'},'Call us'),h('a',{className:'pt-btn pt-btn-ghost',href:wa('Hello Interior Galaxy, I need help with my account.'),target:'_blank',rel:'noreferrer'},'WhatsApp'))));

  const list=h('div',{className:'pt-stack'},
    h('header',{className:'pt-head pt-head-row'},h('div',null,h('h1',null,'Quotations'),h('p',{className:'pt-sub'},'Open a request to see prices, files and the conversation.')),h('a',{className:'pt-btn pt-btn-primary',href:url('/quote.html')},'New quotation')),
    sorted.length?h('div',{className:'pt-list'},...sorted.map(q=>{
      const open=openId===q.id;
      return h('div',{key:q.id,className:'pt-item'+(open?' open':'')},
        h('button',{type:'button',className:'pt-row','aria-expanded':open,onClick:()=>setOpenId(open?'':q.id)},
          h('span',{className:'pt-row-main'},h('b',null,q.quotationNumber),h('small',null,(q.projectType||'Quotation')+' · '+fmtDate(q.createdAt))),
          h(Badge,{status:q.status}),h('span',{className:'pt-chev','aria-hidden':true},open?'−':'+')),
        open&&h('div',{className:'pt-item-body'},h(CustomerQuoteCard,{q,api,token,onDecision:updated=>setQuotes(old=>old.map(item=>item.id===updated.id?{...item,...updated,messages:item.messages}:item))})));
    })):h('section',{className:'pt-card pt-empty'},h('h2',null,'No requests yet'),h('p',{className:'pt-sub'},'Your quotation requests will be listed here.'),h('a',{className:'pt-btn pt-btn-primary',href:url('/quote.html')},'Request a quotation')));

  const [accountMenuOpen,setAccountMenuOpen]=useState(false);
  const accountWidget=h('div',{className:'pt-account-menu-wrap'},
    h('button',{type:'button',className:'pt-account-profile-pill','aria-expanded':accountMenuOpen,onClick:()=>setAccountMenuOpen(v=>!v)},
      h('span',{className:'pt-account-profile-avatar'},initial(customer.name)),
      h('span',{className:'pt-account-profile-copy'},h('b',null,customer.name||'Customer'),h('small',null,customer.email||'Customer account')),
      h('span',{className:'pt-account-profile-chevron'},'⌄')),
    accountMenuOpen&&h('div',{className:'pt-account-profile-popover'},
      h('div',{className:'pt-account-profile-popover-head'},h('b',null,customer.name||'Customer'),h('small',null,customer.email||''),h('span',{className:'pt-account-role'},'Customer account')),
      h('button',{type:'button',onClick:()=>{setAccountMenuOpen(false);document.getElementById('customer-profile-details')?.scrollIntoView({behavior:'smooth',block:'start'})}},'Profile and settings'),
      h('button',{type:'button',onClick:()=>{setAccountMenuOpen(false);document.getElementById('customer-password-settings')?.scrollIntoView({behavior:'smooth',block:'start'})}},'Change password'),
      h('button',{type:'button',className:'pt-account-profile-logout',onClick:()=>{setAccountMenuOpen(false);logout()}},'Logout')));
  const content=tab==='dashboard'?dashboard:tab==='quotations'?list:tab==='messages'?h('div',{className:'pt-stack'},h(CustomerInbox,{quotes,api,token})):
    h('div',{className:'pt-stack pt-account-page'},h('header',{className:'pt-head pt-account-page-head'},h('div',null,h('h1',null,'My account'),h('p',{className:'pt-sub'},'Manage your profile and account security.')),accountWidget),h(ProfilePanel,{customer,token,api,onSaved:setCustomer}),h(PasswordPanel,{api,token}));

  return h('section',{className:'pt-scope pt-portal'},
    h('div',{className:'pt-shell'},
      h('aside',{className:'pt-side'},
        h('a',{className:'pt-side-brand',href:url('/')},h('span',{className:'pt-side-brand-mark'},'IG'),h('span',null,h('b',null,'INTERIOR GALAXY'),h('small',null,'CUSTOMER WORKSPACE'))),
        h('div',{className:'pt-side-label'},'WORKSPACE'),
        h('button',{type:'button',className:'pt-overview-link'+(tab==='dashboard'?' active':''),'aria-current':tab==='dashboard'?'page':undefined,onClick:()=>go('dashboard')},h('span',null,'⌂'),'Overview'),
        h('button',{type:'button',className:'pt-overview-link'+(tab==='profile'?' active':''),'aria-current':tab==='profile'?'page':undefined,onClick:()=>go('profile')},h('span',null,'♙'),'My account'),
        h('nav',{'aria-label':'Account sections'},...navGroups.map(group=>{const links=group.items.map(([id,label,count])=>h('button',{key:id,type:'button',className:tab===id?'active':'','aria-current':tab===id?'page':undefined,onClick:()=>go(id)},label,count?h('i',null,count):null));const expanded=expandedGroup===group.id;return h('section',{key:group.id,className:'pt-nav-group'},h('button',{type:'button',className:'pt-nav-group-trigger'+(group.items.some(([id])=>tab===id)?' group-active':''),'aria-expanded':expanded,onClick:()=>setExpandedGroup(expanded?'':group.id)},h('span',{className:'pt-nav-group-icon'},group.icon),h('b',null,group.label),h('span',{className:'pt-nav-chevron','aria-hidden':true},expanded?'−':'+')),expanded&&h('div',{className:'pt-subnav'},...links))})),
        h('div',{className:'pt-side-bottom'},h('span',{className:'pt-online-dot'}),'Connected workspace')),
      h('div',{className:'pt-main'},h('nav',{className:'pt-breadcrumb','aria-label':'Breadcrumb'},tab==='dashboard'?h('strong',{'aria-current':'page'},'Overview'):h(React.Fragment,null,h('button',{type:'button',onClick:()=>go('dashboard')},'Overview'),h('span',{ariaHidden:true},'/'),h('strong',{'aria-current':'page'},currentLabel))),content)));
}
