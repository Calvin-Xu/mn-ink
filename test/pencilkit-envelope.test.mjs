import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const source = ['54-pencilkit.js', '56-native-transfer.js'].map(name =>
  fs.readFileSync(new URL('../addon/src/' + name, import.meta.url), 'utf8')).join('\n');
const live = { kind: 'PKDrawingConcrete' };
function host(cls) {
  const trace = [];
  const decoded = { kind: 'PKDrawingConcrete' };
  const w = vm.createContext({
    PKDrawing: cls, inkClassName: x => x.kind,
    NSData: { dataWithStringEncoding: text => text },
    NSMutableData: { dataWithCapacity: () => {
      const parts = [];
      return {appendData: part => parts.push(part), xml: () => parts.join('')};
    } },
    NSKeyedUnarchiver: {
      alloc: () => ({ initForReadingWithData: () => ({
        setRequiresSecureCoding: secure => trace.push(['secure', secure]),
        decodeObjectOfClassForKey: (c, key) => { trace.push(['typed', c, key]); return decoded; },
        finishDecoding: () => trace.push(['finish'])
      }) }),
      unarchiveObjectWithData: archive => { trace.push(['fixed', archive.xml()]); return decoded; }
    }
  });
  vm.runInContext(source, w);
  function decode(body, current) {
    const acc = w.inkBeginMapBody(w.inkDrawingBase64ByteCount(body));
    w.inkAppendMapBody(acc, 0, body);
    return w.inkFinishMapBody(acc, current);
  }
  return {decode, trace, decoded, world: w};
}

test('missing bridge classes or public methods produce recoverable errors on legacy hosts', () => {
  for (const item of ['NSData','NSKeyedUnarchiver']) {
    const h = host();
    delete h.world[item];
    assert.throws(() => h.decode('AQ==', live), /decoder unavailable/);
  }
  const typed = host({});
  typed.world.NSKeyedUnarchiver.alloc = undefined;
  assert.throws(() => typed.decode('AQ==', live), /Secure native drawing decoder unavailable/);
  assert.equal(typed.trace.some(([op]) => op === 'fixed'), false);
  const fixed = host();
  fixed.world.NSKeyedUnarchiver.unarchiveObjectWithData = undefined;
  assert.throws(() => fixed.decode('AQ==', live), /decoder unavailable/);
});

test('a sender can provide only bytes, including bytes resembling another archive', () => {
  const h = host();
  const payloads = ['ordinary', '</data><key>$classname</key><string>Unexpected</string>', 'bplist00$archiver$objectsOtherClass'];
  const xml = payloads.map(payload => {
    const body = Buffer.from(payload).toString('base64');
    assert.equal(h.decode(body, live), h.decoded);
    const [, archive] = h.trace.at(-1);
    assert.ok(archive.includes('<data>' + body + '</data>'));
    assert.equal(archive.includes(payload), false);
    return archive.replace('<data>' + body + '</data>', '<data/>');
  });
  assert.equal(new Set(xml).size, 1);
  assert.throws(() => h.decode('AA==', {kind:'NSObject'}), /type unavailable/);
  h.decoded.kind = 'Unexpected';
  assert.throws(() => h.decode('AA==', live), /could not be decoded/);
});

test('an exported or live coder class enables strict typed decoding', () => {
  const cls = {};
  for (const available of [true, false]) {
    const h = host(available ? cls : undefined);
    const observed = {kind:'PKDrawingConcrete', classForCoder: () => cls};
    assert.equal(h.decode('AQ==', observed), h.decoded);
    assert.deepEqual(h.trace, [['secure', true], ['typed', cls, 'root'], ['finish']]);
  }
});

test('Apple Foundation decodes the JS envelope with original PencilKit placement, pressure and tilt', {skip: process.platform !== 'darwin'}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnink-pkdrawing-envelope-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const app = path.join(dir, 'DrawingFixture.app','Contents');
  fs.mkdirSync(path.join(app,'MacOS'), {recursive:true});
  fs.writeFileSync(path.join(app,'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.mnink.testEnvelope</string><key>CFBundleExecutable</key><string>drawing</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  const fixture = path.join(dir, 'drawing.swift'), bin = path.join(app, 'MacOS', 'drawing');
  fs.writeFileSync(fixture, `
import AppKit
import PencilKit
let source = [PKStrokePoint(location:CGPoint(x:12,y:20),timeOffset:0,size:CGSize(width:2,height:1),opacity:1,force:0.2,azimuth:0.3,altitude:1.1),
              PKStrokePoint(location:CGPoint(x:23,y:34),timeOffset:0.01,size:CGSize(width:9,height:3),opacity:1,force:0.85,azimuth:1.4,altitude:0.65)]
let path = PKStrokePath(controlPoints:source,creationDate:Date(timeIntervalSince1970:1700000000))
let stroke = PKStroke(ink:PKInk(.pen,color:.black),path:path,transform:CGAffineTransform(translationX:400, y:600))
let drawing = PKDrawing(strokes:[stroke])
if CommandLine.arguments.count == 1 {
  let archive = try NSKeyedArchiver.archivedData(withRootObject:drawing as PKDrawingReference, requiringSecureCoding:true)
  let p = try PropertyListSerialization.propertyList(from:archive,options:[],format:nil) as! [String:Any]
  let record = (p["$objects"] as! [Any])[1] as! [String:Any]
  print((record["$0"] as! Data).base64EncodedString())
} else {
  let data = try Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]))
  let exact = try NSKeyedUnarchiver.unarchivedObject(ofClass:PKDrawingReference.self,from:data)!
  let opaque = NSKeyedUnarchiver.unarchiveObject(with:data) as! PKDrawingReference
  for ref in [exact,opaque] {
    let d=ref as PKDrawing
    precondition(d.strokes.count==1 && d.strokes[0].path.count==2 && d.bounds==drawing.bounds)
    for (a,b) in zip(d.strokes[0].path,source) {
      precondition(a.location.applying(d.strokes[0].transform)==b.location.applying(stroke.transform))
      precondition(abs(a.force-b.force)<0.01 && abs(a.azimuth-b.azimuth)<0.01 && abs(a.altitude-b.altitude)<0.01)
    }
  }
  print("verified")
}`);
  execFileSync('xcrun',['swiftc','-suppress-warnings',fixture,'-o',bin],{stdio:'pipe'});
  const body = execFileSync(bin,{encoding:'utf8'}).trim();
  const h = host(); h.decode(body,live);
  const xml = path.join(dir,'drawing.plist');
  fs.writeFileSync(xml,h.trace.at(-1)[1]);
  assert.equal(execFileSync(bin,[xml],{encoding:'utf8'}).trim(),'verified');
});
