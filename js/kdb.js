/* Kalima: Supabase backend behind the same small API the page already uses (claude.use('db'|'assets'|'downloads')).
   Installed only when the page is not running inside Claude. */
(function(){
  if(window.claude && window.claude.use) return;
  if(!window.supabase || !window.supabase.createClient) return;
  var URL_='https://nxprynnfzjnwkwamepoz.supabase.co';
  var KEY='sb_publishable_7LSm1xj2Iz9vIHHmvIzA4A_LAOxljZZ';
  var sb=window.supabase.createClient(URL_,KEY,{auth:{persistSession:true,autoRefreshToken:true}});
  var BUCKET='media';
  var admin=null;               // Promise<boolean>
  var subs=[];                  // {table, run}
  var uid=function(){return (crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2))};
  var pub=function(p){return URL_+'/storage/v1/object/public/'+BUCKET+'/'+String(p).split('/').map(encodeURIComponent).join('/')};
  var isAdmin=function(){
    if(!admin) admin=sb.auth.getSession().then(function(r){
      if(!r.data||!r.data.session) return false;
      return sb.rpc('is_admin').then(function(x){return !x.error && x.data===true});
    }).catch(function(){return false});
    return admin;
  };
  var refresh=function(table){subs.forEach(function(s){if(s.table===table)s.run()})};
  var snapDoc=function(id,data){return {id:id,exists:data!=null,data:function(){return data},metadata:{fromCache:false}}};

  async function fetchAll(table,filt){
    var out=[],from=0,step=1000;
    for(;;){
      var q=sb.from(table).select('id,data').order('created_at',{ascending:true}).range(from,from+step-1);
      if(filt) q=q.eq(filt[0],filt[1]);
      var r=await q; if(r.error) throw r.error;
      out=out.concat(r.data||[]);
      if(!r.data||r.data.length<step) break; from+=step;
    }
    if(table==='events' && await isAdmin()){
      var c=await sb.from('event_codes').select('id,data');
      if(!c.error){var m={};(c.data||[]).forEach(function(x){m[x.id]=x.data&&x.data.code});out=out.map(function(e){return {id:e.id,data:m[e.id]?Object.assign({},e.data,{code:m[e.id]}):e.data}})}
    }
    return out;
  }
  async function writeCode(id,d){
    if(!('code' in d)) return d;
    var code=String(d.code||'').trim(); d=Object.assign({},d); delete d.code; d.locked=!!code;
    if(code){var r=await sb.from('event_codes').upsert({id:id,data:{code:code}}); if(r.error) throw r.error}
    else await sb.from('event_codes').delete().eq('id',id);
    return d;
  }
  function doc(path){
    var i=path.indexOf('/'),table=path.slice(0,i),id=path.slice(i+1);
    return {id:id,path:path,
      get:async function(){var r=await sb.from(table).select('id,data').eq('id',id).maybeSingle();if(r.error)throw r.error;return snapDoc(id,r.data?r.data.data:null)},
      set:async function(d){var r=await sb.from(table).upsert({id:id,data:d});if(r.error)throw r.error;refresh(table)},
      update:async function(d){
        var cur=await sb.from(table).select('data').eq('id',id).maybeSingle();if(cur.error)throw cur.error;
        if(table==='events'){var hadCode=('code' in d);var d2=await writeCode(id,d);if(hadCode)d=d2}
        var nd=Object.assign({},(cur.data&&cur.data.data)||{},d);delete nd.code;
        var r=await sb.from(table).update({data:nd}).eq('id',id);if(r.error)throw r.error;refresh(table)},
      delete:async function(){var r=await sb.from(table).delete().eq('id',id);if(r.error)throw r.error;refresh(table)},
      onSnapshot:function(next,err){
        var run=function(){sb.from(table).select('id,data').eq('id',id).maybeSingle().then(function(r){if(r.error){err&&err(r.error);return}next(snapDoc(id,r.data?r.data.data:null))})};
        var s={table:table,run:run};subs.push(s);run();return function(){subs=subs.filter(function(x){return x!==s})};
      }};
  }
  function coll(table,filt){
    return {
      where:function(f,op,v){return coll(table,[f,v])},
      doc:function(id){return doc(table+'/'+(id||uid()))},
      add:async function(d){
        var id=uid(),code=null;
        if(table==='events'&&'code' in d){code=d.code;d=Object.assign({},d);delete d.code}
        var r=await sb.from(table).insert({id:id,data:d});if(r.error)throw r.error;
        if(code) await writeCode(id,{code:code}).then(function(x){return sb.from('events').update({data:Object.assign({},d,x)}).eq('id',id)});
        if(table!=='leads')refresh(table);return {id:id}},
      onSnapshot:function(next,err){
        var run=function(){fetchAll(table,filt).then(function(rows){var docs=rows.map(function(x){return snapDoc(x.id,x.data)});next({docs:docs,size:docs.length,empty:!docs.length,metadata:{fromCache:false}})},function(e){err&&err(e)})};
        var s={table:table,run:run};subs.push(s);run();return function(){subs=subs.filter(function(x){return x!==s})};
      }};
  }
  var db={doc:doc,collection:function(c){return coll(c)},
    checkCode:async function(ev,code){var r=await sb.rpc('check_code',{ev_id:ev,code:code});return !r.error&&r.data===true},
    unlock:async function(ev,code){var r=await sb.rpc('unlock_photos',{ev_id:ev,code:code});if(r.error)throw r.error;return (r.data||[]).map(function(x){return Object.assign({id:x.id},x.data)})}};
  var assets={
    upload:async function(b){var ext=(b.type==='image/png')?'png':(b.type==='image/webp'?'webp':'jpg');var p='p/'+uid()+'.'+ext;
      var r=await sb.storage.from(BUCKET).upload(p,b,{contentType:b.type||'image/jpeg',cacheControl:'31536000',upsert:false});
      if(r.error){var e=new Error(r.error.message);if(/quota|exceed|size/i.test(r.error.message))e.code='quota_exceeded';throw e}return {id:p,url:pub(p)}},
    delete:async function(p){if(!p||/^https?:|^img\/|^clients\//.test(p))return;await sb.storage.from(BUCKET).remove([p])}};
  var downloads={save:async function(o){var u=URL.createObjectURL(o.data);var a=document.createElement('a');a.href=u;a.download=o.filename||'kalima.jpg';document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(u)},4000)}};
  window.KDB={sb:sb,pub:pub,isAdmin:isAdmin,
    login:async function(email,pw){var r=await sb.auth.signInWithPassword({email:email,password:pw});if(r.error)throw r.error;admin=null;return isAdmin()},
    logout:async function(){await sb.auth.signOut();admin=null}};
  window.claude={use:async function(name){
    if(name==='db')return db;
    if(name==='downloads')return downloads;
    if(name==='assets')return (await isAdmin())?assets:null;
    return null}};
})();
