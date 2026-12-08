// Run with Node 20+ and Python 3. The source pair stays outside the public checkout.
// node scripts/publish-snapshot.mjs public/p/<slug> <absolute-page.html> <absolute-db.sqlite> YYYY-MM-DD
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {gzipSync} from 'node:zlib'
import {webcrypto,randomBytes} from 'node:crypto'
const [dir,html,sql,date]=process.argv.slice(2)
if (!dir||!html||!sql||!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Expected an output directory, HTML, SQLite and ISO date')
const source=fs.readFileSync(html), database=fs.readFileSync(sql)
const shell=fs.readFileSync(path.join(dir,'index.html'),'utf8')
const pub=JSON.parse(shell.match(/id="recipient">([^<]+)</)[1])
const count=Number(execFileSync('python3',['-c',`
import sys,sqlite3,json,re,pathlib
p=pathlib.Path(sys.argv[2]).resolve()
if pathlib.Path(str(p)+'-wal').exists():raise ValueError('Checkpoint the database before packaging')
db=sqlite3.connect(p.as_uri()+'?mode=ro&immutable=1',uri=True)
db.row_factory=sqlite3.Row
def check(ok,reason):
 if not ok:raise ValueError(reason)
check(db.execute('pragma integrity_check').fetchone()[0]=='ok','Database integrity')
check(not db.execute('pragma foreign_key_check').fetchall(),'Foreign keys')
d=json.loads(pathlib.Path(sys.argv[1]).read_text().split('type="application/json">')[1].split('</script>')[0])
ids={r['source_id'] for r in d['sources']}
for t,data in d.items():
 check(re.fullmatch('[a-z_]+',t),'Invalid table')
 check([dict(r) for r in db.execute('SELECT * FROM '+t)]==data,'Page and database differ in '+t)
 for r in data:
  for k in ('sources','strategy_sources','aum_sources'):check(set((r.get(k) or '').split())<=ids,'Unknown source')
n=db.execute('select count(*) from study_offices').fetchone()[0]
check(n>0 and len(d['product_coverage'])==n*len(d['product_summary']),'Incomplete coverage')
print(n)
`,html,sql],{encoding:'utf8'}))
if(!fs.readFileSync(html).equals(source)||!fs.readFileSync(sql).equals(database))throw Error('Inputs changed during validation')
const file=path.parse(sql).name,title=source.toString().match(/<title>(.*?)<\/title>/)[1]
const header=Buffer.from(JSON.stringify({size:source.length,count,date,file,title})+'\n')
const data=gzipSync(Buffer.concat([header,source,database]),{level:9})
const {subtle}=webcrypto,alg={name:'ECDH',namedCurve:'P-256'}
const recipient=await subtle.importKey('jwk',pub,alg,false,[])
const ephemeral=await subtle.generateKey(alg,true,['deriveBits'])
const info=await subtle.exportKey('raw',ephemeral.publicKey)
const secret=await subtle.deriveBits({name:'ECDH',public:recipient},ephemeral.privateKey,256)
const seed=await subtle.importKey('raw',secret,'HKDF',false,['deriveKey'])
const iv=randomBytes(12)
const key=await subtle.deriveKey({name:'HKDF',salt:iv,hash:'SHA-256',info},seed,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
const enc=await subtle.encrypt({name:'AES-GCM',iv},key,data)
if(!Buffer.from(await subtle.decrypt({name:'AES-GCM',iv},key,enc)).equals(data))throw Error('Round trip failed')
const out=path.join(dir,'edition.bin')
fs.writeFileSync(out+'.tmp',Buffer.concat([Buffer.from(info),iv,Buffer.from(enc)]),{flag:'wx'})
fs.renameSync(out+'.tmp',out)
console.log('Validated and encrypted both files for '+date)
