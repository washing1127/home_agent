import { compare, type Transport } from './compare';
import { validReply } from './protocol-replay';

const args = process.argv.slice(2);
if (args.filter(a=>a!=='--live').length > 1 || args.some(arg=>!['--live','--assistant-json','--verify'].includes(arg))) throw new Error('Unknown option');
const live = args.includes('--live');
const key = live ? process.env.DEEPSEEK_API_KEY : undefined;
if (live && !key) throw new Error('Missing DEEPSEEK_API_KEY');
const transport:Transport = live
  ? (body,signal) => fetch('https://api.deepseek.com/chat/completions',{
    method:'POST',redirect:'error',body,signal,
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
  })
  : async () => Response.json({model:'offline',usage:{total_tokens:1},
    choices:[{message:{content:JSON.stringify({...JSON.parse(validReply),dietWriteStatus:'not_requested'})}}]});
const report = await compare(transport,undefined,args.includes('--verify')?'verify':args.includes('--assistant-json')?'assistant_json':'retry');
console.log(JSON.stringify({mode:live?'live':'dry_run',...report,
  tokens:live ? report.tokens : 0, calls:live ? report.calls : 0,
  rows:live ? report.rows : report.rows.map(row=>({...row,tokens:null})),
},null,2));
if (report.stopped !== 'complete') process.exitCode = 1;
