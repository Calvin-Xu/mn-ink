import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import vm from 'node:vm';

function host() {
  let archive, packet;
  class Bytes {
    constructor(buffer = Buffer.alloc(0)) { this.buffer = buffer; }
    length() { return this.buffer.length; }
    appendData(value) { this.buffer = Buffer.concat([this.buffer, value.buffer]); }
    subdataWithRange({location,length}) { return new Bytes(this.buffer.subarray(location,location+length)); }
  }
  const live = {kind:'PKDrawingConcrete'}, instance = {kind:'PKDrawing'};
  const w = vm.createContext({
    inkClassName:draw => draw.kind,
    NSData:{dataWithStringEncoding:(s,encoding) => new Bytes(Buffer.from(s,encoding === 5 ? 'latin1' : 'utf8'))},
    NSMutableData:{dataWithCapacity:() => new Bytes()},
    NSKeyedUnarchiver:{unarchiveObjectWithData:data => {
      if (data.buffer.subarray(0,8).toString() === 'bplist00') { archive = data.buffer; return instance; }
      packet = data.buffer;
      const match = /<data>([A-Za-z0-9+/=]*)<\/data>/.exec(packet.toString());
      return new Bytes(Buffer.from(match[1],'base64'));
    }}
  });
  for (const file of ['54-pencilkit.js','56-native-transfer.js'])
    vm.runInContext(fs.readFileSync(new URL('../addon/src/'+file,import.meta.url),'utf8'),w);
  return {w, live, Bytes, archive:() => archive, packet:() => packet, instance};
}

test('reconstructs sparse edits with moved base ranges and tightly packed literals', () => {
  const {w,live,Bytes,instance} = host();
  const base = new Bytes(Buffer.from('0123456789ABCDEFGHIJ'));
  const literal = Buffer.from('abcde');
  // Prefix 01, literal a, copied A..D, literal bcd, copied 5..7, literal e, suffix IJ.
  const meta = {fullSize:16,prefix:2,suffix:2,copies:[[3,10,4],[10,5,3]]};
  const acc = w.inkBeginCanonicalBody(literal.length);
  assert.throws(() => w.inkAppendCanonicalBody(acc,1,literal.toString('base64')), /order/);
  assert.throws(() => w.inkAppendCanonicalBody(acc,0,'abc</data>'), /chunk/);
  w.inkAppendCanonicalBody(acc,0,literal.toString('base64'));
  const result = w.inkFinishCanonicalBody(acc,live,base,meta);
  assert.equal(result.bytes.buffer.toString(),'01aABCDbcd567eIJ');
  assert.deepEqual(result.middle.buffer,literal);
  assert.equal(result.drawing,instance);
  assert.throws(() => w.inkFinishCanonicalBody(acc,live,base,meta), /Incomplete/);
  assert.equal(base.buffer.toString(),'0123456789ABCDEFGHIJ');
});

test('canonical byte patches cover whole transfers, deletions with zero literals, and bad metadata', () => {
  const {w,live,Bytes} = host(), base = new Bytes(Buffer.from('12345678')), empty = new Bytes();
  const whole = {fullSize:8,prefix:0,suffix:0};
  assert.equal(w.inkRebuildCanonicalBytes(null,base,whole),base);
  const cut = w.inkFinishCanonicalBody(w.inkBeginCanonicalBody(0),live,base,{fullSize:3,prefix:1,suffix:2});
  assert.equal(cut.bytes.buffer.toString(),'178');
  for (const meta of [
    {fullSize:2,prefix:2,suffix:1}, {fullSize:2,prefix:2,suffix:-1},
    {fullSize:8,prefix:0,suffix:0,copies:[[0,1,8]]},
    {fullSize:8,prefix:0,suffix:0,copies:[[0,0,6],[5,5,1]]},
    {fullSize:8,prefix:1,suffix:1,copies:[[2,3,0]]}, {fullSize:8,prefix:2,suffix:6,copies:[[4,0,1]]},
    {fullSize:8,prefix:2,suffix:2}, {fullSize:Number.MAX_SAFE_INTEGER+1,prefix:0,suffix:0}])
    assert.throws(() => w.inkRebuildCanonicalBytes(base,empty,meta));
  const many = {fullSize:257,prefix:0,suffix:0,copies:Array.from({length:257},(_,i)=>[i,0,1])};
  assert.throws(() => w.inkFinishCanonicalBody(w.inkBeginCanonicalBody(0),live,base,many),/copy ranges/);
  assert.throws(() => w.inkFinishCanonicalBody(w.inkBeginCanonicalBody(1),live,base,whole),/Incomplete/);
});

test('Foundation and PencilKit decode the actual binary host envelope, raw literal packet and native stroke', {skip:process.platform !== 'darwin'}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'mnink-canonical-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const app = path.join(dir,'CanonicalTest.app/Contents'), bin = path.join(app,'MacOS/check');
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  fs.writeFileSync(path.join(app,'Info.plist'),'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.github.mnink.tests.canonical</string><key>CFBundleExecutable</key><string>check</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  const script = path.join(dir,'check.swift'), dataPath = path.join(dir,'body');
  fs.writeFileSync(script,`
import AppKit
import PencilKit
func load(_ file: String) throws -> Data { try Data(contentsOf: URL(fileURLWithPath:file)) }
let args = CommandLine.arguments
if args.count == 2 {
    let samples = [PKStrokePoint(location:CGPoint(x:5,y:11),timeOffset:0,size:CGSize(width:2,height:3),opacity:1,force:0.2,azimuth:0.3,altitude:1.15),
                   PKStrokePoint(location:CGPoint(x:41,y:93),timeOffset:0.02,size:CGSize(width:6,height:8),opacity:1,force:0.87,azimuth:1.3,altitude:0.62)]
    let stroke = PKStroke(ink:PKInk(.pen,color:.black),path:PKStrokePath(controlPoints:samples,creationDate:Date()))
    try PKDrawing(strokes:[stroke]).dataRepresentation().write(to:URL(fileURLWithPath:args[1]))
} else {
    let expected = try load(args[1])
    let literal = NSKeyedUnarchiver.unarchiveObject(with:try load(args[2])) as! Data
    precondition(literal == expected)
    let archive = try load(args[3])
    let typed = try NSKeyedUnarchiver.unarchivedObject(ofClass:PKDrawingReference.self,from:archive)!
    let opaque = NSKeyedUnarchiver.unarchiveObject(with:archive) as! PKDrawingReference
    let original = try PKDrawing(data:expected)
    for drawing in [typed,opaque] {
        let d = drawing as PKDrawing
        precondition(d.strokes.count == 1 && d.strokes[0].id == original.strokes[0].id)
        precondition(d.strokes[0].path[1].force == original.strokes[0].path[1].force && d.strokes[0].path[1].altitude == original.strokes[0].path[1].altitude)
        precondition(d.strokes[0].path[1].location == CGPoint(x:41,y:93))
    }
    print("verified")
}`);
  execFileSync('xcrun',['swiftc','-suppress-warnings',script,'-o',bin],{stdio:'pipe'});
  execFileSync(bin,[dataPath]);
  const h = host(), raw = fs.readFileSync(dataPath), acc = h.w.inkBeginCanonicalBody(raw.length);
  h.w.inkAppendCanonicalBody(acc,0,raw.toString('base64'));
  h.w.inkFinishCanonicalBody(acc,h.live,null,{fullSize:raw.length,prefix:0,suffix:0});
  const packet = path.join(dir,'literal.plist'), archive = path.join(dir,'drawing.plist');
  fs.writeFileSync(packet,h.packet()); fs.writeFileSync(archive,h.archive());
  assert.equal(execFileSync(bin,[dataPath,packet,archive],{encoding:'utf8'}).trim(),'verified');
});

test('large native range offsets stay exact and copies avoid archive-sized JS strings', () => {
  const {w,live,instance} = host();
  const slices = [];
  class VirtualData {
    constructor(size) { this.size = size; this.parts = []; }
    length() { return this.size; }
    appendData(other) { this.size += other.length(); this.parts.push(other); }
    base64Encoding() { assert.fail('canonical base encoded as Base64'); }
    subdataWithRange({location,length}) {
      assert.ok(location >= 0 && length > 0 && location <= this.size-length);
      slices.push([location,length]);
      return new VirtualData(length);
    }
  }
  // Simulate Foundation owning a multi-GiB canvas without allocating it in the JS test.
  const baseSize = 2 ** 32 + 731, base = new VirtualData(baseSize), literals = new VirtualData(8);
  w.NSMutableData.dataWithCapacity = () => new VirtualData(0);
  const joined = w.inkRebuildCanonicalBytes(base,literals,{fullSize:baseSize+8,prefix:baseSize-3,suffix:3});
  assert.equal(joined.size,baseSize+8);
  assert.ok(slices.some(([offset]) => offset > 2 ** 32));
  assert.ok(slices.every(([,n]) => n <= 4*1024*1024));
  w.NSKeyedUnarchiver.unarchiveObjectWithData = envelope => {
    const [head,raw,tail] = envelope.parts;
    assert.equal(raw,joined);
    assert.equal(head.buffer.readBigUInt64BE(head.length()-8),BigInt(joined.size));
    assert.equal(tail.buffer.readBigUInt64BE(tail.length()-8),BigInt(joined.size+head.length()));
    return instance;
  };
  assert.equal(w.inkCanonicalDrawingFromBytes(joined,live),instance);
});
