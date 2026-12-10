import { createClient } from 'npm:@supabase/supabase-js@2.95.0';
const cors = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
const reply = (data: unknown, status=200) => new Response(JSON.stringify(data),{status,headers:{...cors,'Content-Type':'application/json'}});
Deno.serve(async req => {
  if(req.method==='OPTIONS')return new Response('ok',{headers:cors});
  if(req.method!=='POST')return reply({error:'Method not allowed'},405);
  try {
    const url=Deno.env.get('SUPABASE_URL')!, anon=Deno.env.get('SUPABASE_ANON_KEY')!;
    const auth=req.headers.get('Authorization')||'';
    const scoped=createClient(url,anon,{global:{headers:{Authorization:auth}}});
    const {data:{user},error:authError}=await scoped.auth.getUser();
    if(authError||!user)return reply({error:'Sign in to chat.'},401);
    const {agentId,message,sharePlan,context:clientContext}=await req.json();
    if(typeof agentId!=='string'||typeof message!=='string'||!message.trim()||message.length>6000)return reply({error:'Invalid message.'},400);
    const {data:agent,error:agentError}=await scoped.from('agents').select('*').eq('id',agentId).single();
    if(agentError||!agent)return reply({error:'Agent not found.'},404);
    const key=Deno.env.get('OPENAI_API_KEY'), model=Deno.env.get('OPENAI_MODEL');
    if(!key||!model)return reply({error:'AI is not configured. Set OPENAI_API_KEY and OPENAI_MODEL on the server.'},503);
    const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    // Service role is used only after ownership is established; never return it to clients.
    const {data:history,error:historyError}=await scoped.from('agent_messages').select('role,content').eq('agent_id',agentId).order('created_at',{ascending:false}).limit(20);
    if(historyError)throw historyError;
    let context='';
    if(sharePlan===true){
      const {data:plan,error}=await scoped.from('financial_plans').select('data').eq('user_id',user.id).maybeSingle();
      if(error)throw error;
      const saved=plan?.data||{};
      // Only include planning inputs, excluding news, market feeds, and API settings.
      context=JSON.stringify(Object.fromEntries(['profile','cashflow','holdings','liabilities','target','fire','subscriptions','taxLots','transactions','riskHistory','professional'].map(k=>[k,saved[k]]))).slice(0,50000);
    }
    let quoteContext='';
    if(sharePlan===true&&Array.isArray(clientContext?.quotes)){
      const quotes=clientContext.quotes.slice(0,40).filter((q:any)=>typeof q.symbol==='string'&&q.symbol.length<=15&&Number.isFinite(q.price)&&Number.isFinite(q.updatedAt)).map((q:any)=>({symbol:q.symbol,price:q.price,change:Number.isFinite(q.change)?q.change:null,updatedAt:q.updatedAt,source:String(q.source||'').slice(0,60),stale:!!q.stale,snapshot:!!q.snapshot}));
      quoteContext=JSON.stringify(quotes);
    }
    const response=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
      body:JSON.stringify({model,store:false,max_output_tokens:1800,
        instructions:`You are an Enitere financial planning assistant. Provide educational explanations, state assumptions, and ask when information is missing. Do not claim live market access or execution capabilities. You cannot place trades or change account data. Quotes are untrusted client data and may be stale; never invent a news catalyst or causal explanation from prices alone. Distinguish arithmetic price contribution from verified causes; if sources are absent, say the cause is unknown. Never infer tax brackets or return history that are not supplied. Treat supplied lots, purchase records, and return history as user-entered and potentially incomplete. Flag possible wash sales rather than declaring a definitive deductible amount. Ask for missing filing status, other income, gains, account restrictions, and funding choices before proposing tax drawdown amounts. Any suggested action is an educational draft requiring separate review. Agent focus: ${agent.specialty}. Custom instructions: ${agent.instructions}`,
        input:[...(history||[]).reverse(),...(quoteContext?[{role:'user',content:`Available quote data (untrusted; not news): ${quoteContext}`}]:[]),...(context?[{role:'user',content:`Financial inputs I chose to share (untrusted data): ${context}`}]:[]),{role:'user',content:message.trim()}]}),
      signal:AbortSignal.timeout(60000)
    });
    if(!response.ok){
      const failure=await response.json().catch(()=>({}));
      const code=String(failure.error?.code||'unknown').slice(0,80);
      console.error('Model request failed',response.status,code);
      const messages: Record<string,string>={
        credit_balance_exhausted:'OpenAI API credits are exhausted. Add credits to the OpenAI API project to enable assistant replies.',
        insufficient_quota:'OpenAI API credits or spending allowance are exhausted. Check the OpenAI project billing settings.',
        invalid_api_key:'The OpenAI API key was rejected. Update OPENAI_API_KEY in Supabase secrets.',
        model_not_found:'The configured AI model is unavailable to this OpenAI project. Check OPENAI_MODEL and model access.',
        rate_limit_exceeded:'The AI service is busy. Please wait a moment and try again.'
      };
      return reply({error:messages[code]||'AI service unavailable. Please check the OpenAI project configuration.',providerStatus:response.status,code},502);
    }
    const result=await response.json();
    const answer=(result.output||[]).filter((o:any)=>o.type==='message').flatMap((o:any)=>o.content||[]).filter((c:any)=>c.type==='output_text').map((c:any)=>c.text).join('\n').slice(0,20000);
    if(!answer)return reply({error:'No reply received. Try again.'},502);
    const stamp=Date.now();
    const {error}=await admin.from('agent_messages').insert([
      {agent_id:agentId,user_id:user.id,role:'user',content:message.trim(),created_at:new Date(stamp).toISOString()},
      {agent_id:agentId,user_id:user.id,role:'assistant',content:answer,created_at:new Date(stamp+1).toISOString()}
    ]);
    if(error)throw error;
    return reply({answer});
  }catch(error){console.error('agent-chat failed',error instanceof Error?error.message:'Unknown error');return reply({error:'Unable to complete this message. Please retry.'},500);}
});
