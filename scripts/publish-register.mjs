// Node 20+ and Python 3. Put the two inputs outside the checkout.
// node scripts/publish-register.mjs public/p/<id> <map.html> <register.xlsx> YYYY-MM-DD
// Only the sealed edition changes. A matching file pair is a no-op.
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {gzipSync} from 'node:zlib'
import {webcrypto,randomBytes,createHash} from 'node:crypto'
const [dir,html,book,date]=process.argv.slice(2)
if (!dir||!html||!book||!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Expected directory, HTML, XLSX and date')
const page=fs.readFileSync(html), xls=fs.readFileSync(book)
const out=path.join(dir,'edition.bin')
const shell=fs.readFileSync(path.join(dir,'index.html'),'utf8')
const pub=JSON.parse(shell.match(/id="recipient">([^<]+)</)[1])
const fingerprint=createHash('sha256').update(page).update(xls).digest()
if(fs.existsSync(out)&&fs.readFileSync(out).subarray(0,32).equals(fingerprint)){
 console.log('Already up to date')
 process.exit(0)
}
const data=JSON.parse(page.toString().split('<script>const D=')[1].split(';\nconst $=')[0])
if(data.permissions && data.reg.some(([id])=>/^L\d+$/.test(id)&&data.permissions[id]?.length!==5))throw Error('Incomplete permission fields')
const ids=Object.fromEntries(data.reg.map(([code,...fields])=>[code,[...(data.permissions?.[code]??[]),...fields]]))
if(!data.vm||data.vm.length<3||!data.assets.length||!ids.V01||!ids.V18||Object.keys(ids).length!==data.reg.length)throw Error('Incomplete or duplicate entries in map')
execFileSync('python3',['-c',`
import sys, json, zipfile, re, xml.etree.ElementTree as ET
ids=json.load(sys.stdin)
z=zipfile.ZipFile(sys.argv[1])
if z.testzip() or any('vbaProject' in name for name in z.namelist()):raise ValueError('Invalid workbook')
shared=[]
if 'xl/sharedStrings.xml' in z.namelist():
 shared=[''.join(node.itertext()) for node in ET.fromstring(z.read('xl/sharedStrings.xml'))]
def value(c):
 if c.get('t')=='inlineStr':return ''.join(c.itertext())
 v=c.findtext('{*}v','')
 return shared[int(v)] if c.get('t')=='s' else v
found=set()
for name in z.namelist():
 if not re.fullmatch('xl/worksheets/sheet[0-9]+[.]xml',name):continue
 for row in ET.fromstring(z.read(name)).findall('.//{*}row'):
  cells={re.sub('[0-9]+','',c.get('r')):value(c) for c in row.findall('{*}c')}
  key=cells.get('B','')
  if key in ids:
   if [cells.get(chr(67+i),'') for i in range(len(ids[key]))]!=ids[key]:raise ValueError('Workbook and map differ at '+key)
   found.add(key)
if found!=set(ids):raise ValueError('Missing register entries')
`,book],{input:JSON.stringify(ids)})
if(!fs.readFileSync(html).equals(page)||!fs.readFileSync(book).equals(xls)) throw Error('Source files changed during validation')
const meta={size:page.length,count:data.reg.length,date,title:page.toString().match(/<title>(.*?)<\/title>/)[1],page:path.basename(html),book:path.basename(book)}
const payload=gzipSync(Buffer.concat([Buffer.from(JSON.stringify(meta)+'\n'),page,xls]),{level:9})
const {subtle}=webcrypto,alg={name:'ECDH',namedCurve:'P-256'}
const recipient=await subtle.importKey('jwk',pub,alg,false,[])
const ephemeral=await subtle.generateKey(alg,true,['deriveBits'])
const info=await subtle.exportKey('raw',ephemeral.publicKey)
const secret=await subtle.deriveBits({name:'ECDH',public:recipient},ephemeral.privateKey,256)
const seed=await subtle.importKey('raw',secret,'HKDF',false,['deriveKey'])
const iv=randomBytes(12)
const key=await subtle.deriveKey({name:'HKDF',salt:iv,hash:'SHA-256',info},seed,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
const options={name:'AES-GCM',iv,additionalData:fingerprint}
const enc=await subtle.encrypt(options,key,payload)
if(!Buffer.from(await subtle.decrypt(options,key,enc)).equals(payload))throw Error('Round trip failed')
fs.writeFileSync(out+'.tmp',Buffer.concat([fingerprint,Buffer.from(info),iv,Buffer.from(enc)]),{flag:'wx'})
fs.renameSync(out+'.tmp',out)
console.log('Validated and encrypted both files for '+date)
