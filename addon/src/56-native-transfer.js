// Divisible by three so that each full slice encodes without '=' padding.
var INK_MAP_CHUNK_BYTES = 192 * 1024;

function inkMapChunkSize(size, index) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= Math.ceil(size / INK_MAP_CHUNK_BYTES))
    throw new Error('Invalid native drawing chunk index.');
  return Math.min(size - index * INK_MAP_CHUNK_BYTES, INK_MAP_CHUNK_BYTES);
}

function inkMapDataLength(data) {
  return data && (typeof data.length === 'function' ? data.length() : data.length);
}

function inkPrepareMapUpload(nativeDrawing, rawLimit) {
  if (!inkIsPencilDrawing(nativeDrawing)) throw new Error('Native drawing type unavailable.');
  var archive, encoding;
  if (Number.isSafeInteger(rawLimit) && rawLimit > 0) {
    // JSBridge can expose this public PKDrawing getter as a method, a
    // property, or only through NSObject's selector interface.
    try {
      var raw = nativeDrawing.dataRepresentation;
      if (typeof raw === 'function') raw = nativeDrawing.dataRepresentation();
      if (!raw && typeof nativeDrawing.performSelector === 'function') raw = nativeDrawing.performSelector('dataRepresentation');
      var length = inkMapDataLength(raw);
      if (Number.isSafeInteger(length) && length > 0 && length <= rawLimit && typeof raw.subdataWithRange === 'function') {
        // JSB sometimes returns an opaque object even for a valid NSData.
        // Verify a slice can be read before committing to the wire format.
        var prefix = raw.subdataWithRange({location: 0, length: 1});
        if (inkMapDataLength(prefix) === 1 && typeof prefix.base64Encoding === 'function' &&
            inkDrawingBase64ByteCount(String(prefix.base64Encoding())) === 1) {
          archive = raw;
          encoding = 'pencilKit';
        }
      }
    } catch (_) {} // Older hosts can expose the drawing as an opaque native object.
  }
  if (!archive) archive = NSKeyedArchiver.archivedDataWithRootObject(nativeDrawing);
  return inkMapUploadBytes(archive, encoding);
}

function inkMapUploadBytes(archive, encoding) {
  var size = inkMapDataLength(archive);
  if (!Number.isSafeInteger(size) || size <= 0 || typeof archive.subdataWithRange !== 'function')
    throw new Error('Unable to read the native drawing archive.');
  return {
    size: size, encoding: encoding,
    chunk: function (index) {
      var bytes = inkMapChunkSize(size, index);
      var slice = archive.subdataWithRange({location: index * INK_MAP_CHUNK_BYTES, length: bytes});
      if (!slice || inkMapDataLength(slice) !== bytes) throw new Error('Incomplete native drawing archive.');
      return String(slice.base64Encoding());
    }
  };
}

function inkBeginMapBody(rawLength) {
  if (!Number.isSafeInteger(rawLength) || rawLength <= 0) throw new Error('Invalid native drawing length.');
  if (typeof NSMutableData === 'undefined' || typeof NSMutableData.dataWithCapacity !== 'function')
    throw new Error('Native drawing decoder unavailable.');
  // Do not preallocate a large buffer based on a peer's advertised size.
  var archive = NSMutableData.dataWithCapacity(INK_MAP_CHUNK_BYTES);
  if (!archive) throw new Error('Could not build the native drawing.');
  archive.appendData(inkDrawingXMLData(INK_DRAWING_XML_START));
  return {size: rawLength, index: 0, archive: archive};
}

function inkAppendMapBody(acc, index, chunk) {
  if (!acc || !acc.archive || index !== acc.index) throw new Error('Native drawing chunks arrived out of order.');
  var bytes = inkMapChunkSize(acc.size, index);
  if (typeof chunk !== 'string' || chunk.length !== 4 * Math.ceil(bytes / 3) ||
      inkDrawingBase64ByteCount(chunk) !== bytes) throw new Error('Invalid native drawing chunk.');
  acc.archive.appendData(inkDrawingXMLData(chunk));
  acc.index++;
}

function inkFinishMapBody(acc, liveDrawing) {
  if (!acc || !acc.archive || acc.index !== Math.ceil(acc.size / INK_MAP_CHUNK_BYTES))
    throw new Error('Incomplete native drawing transfer.');
  var archive = acc.archive;
  acc.archive = null;
  archive.appendData(inkDrawingXMLData(INK_DRAWING_XML_END));
  return inkUnarchivePencilDrawing(archive, liveDrawing);
}

// A canonical reply contains raw PencilKit bytes for just the literal parts.
// The verified cached revision supplies the other byte ranges. All large byte
// objects remain NSData inside MarginNote; only each wire chunk crosses JSB.
function inkBeginCanonicalBody(size) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid native handwriting literal length.');
  return {size:size, index:0, literals:NSMutableData.dataWithCapacity(Math.min(size, INK_MAP_CHUNK_BYTES))};
}

function inkDecodeLiteralChunk(chunk, length) {
  if (typeof chunk !== 'string' || chunk.length !== 4 * Math.ceil(length / 3) ||
      inkDrawingBase64ByteCount(chunk) !== length) throw new Error('Invalid native drawing chunk.');
  // The released Mac host exposes NSKeyedUnarchiver but does not export
  // NSData's modern Base64 initializer. Only the validated text inside the
  // single <data> element comes from the peer. The archive has no class names.
  var xml = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
    '<key>$archiver</key><string>NSKeyedArchiver</string><key>$version</key><integer>100000</integer>' +
    '<key>$top</key><dict><key>root</key><dict><key>CF$UID</key><integer>1</integer></dict></dict>' +
    '<key>$objects</key><array><string>$null</string><data>' + chunk + '</data></array></dict></plist>';
  var bytes = NSKeyedUnarchiver.unarchiveObjectWithData(inkDrawingXMLData(xml));
  if (inkMapDataLength(bytes) !== length || typeof bytes.subdataWithRange !== 'function')
    throw new Error('Unable to decode the native handwriting literal.');
  return bytes;
}

function inkAppendCanonicalBody(acc, index, chunk) {
  if (!acc || !acc.literals || index !== acc.index) throw new Error('Native drawing chunks arrived out of order.');
  var length = inkMapChunkSize(acc.size, index);
  acc.literals.appendData(inkDecodeLiteralChunk(chunk, length));
  acc.index++;
}

function inkAppendNativeRange(result, source, offset, length, size) {
  if (length === 0) return;
  if (offset === 0 && length === size) { result.appendData(source); return; }
  // Limit the size of temporary slices for hosts whose subdata copies bytes.
  while (length > 0) {
    var part = Math.min(length, 4 * 1024 * 1024);
    var slice = source.subdataWithRange({location:offset, length:part});
    if (inkMapDataLength(slice) !== part) throw new Error('Incomplete native handwriting byte range.');
    result.appendData(slice);
    length -= part;
    offset += part;
  }
}

function inkRebuildCanonicalBytes(base, literals, meta) {
  var literalSize = inkMapDataLength(literals), baseSize = base ? inkMapDataLength(base) : 0;
  if (!meta || !Number.isSafeInteger(literalSize) || literalSize < 0 ||
      !Number.isSafeInteger(baseSize) || baseSize < 0) throw new Error('Invalid native handwriting patch.');
  var size = meta.fullSize, prefix = meta.prefix, suffix = meta.suffix;
  var copies = meta.copies === undefined ? [] : meta.copies;
  if (![size,prefix,suffix].every(Number.isSafeInteger) || size <= 0 || prefix < 0 || suffix < 0 ||
      prefix > size - suffix || prefix > baseSize - suffix || !Array.isArray(copies))
    throw new Error('Invalid native handwriting patch bounds.');
  var end = size - suffix, position = prefix, gaps = 0;
  for (var i = 0; i < copies.length; i++) {
    var c = copies[i];
    if (!Array.isArray(c) || c.length !== 3 || !c.every(Number.isSafeInteger) ||
        c[0] < position || c[1] < 0 || c[2] <= 0 || c[0] > end - c[2] || c[1] > baseSize - c[2])
      throw new Error('Invalid native handwriting copy range.');
    gaps += c[0] - position;
    position = c[0] + c[2];
  }
  if (gaps + (end - position) !== literalSize) throw new Error('Native handwriting patch lengths do not match.');
  if (size === literalSize) return literals;
  var result = NSMutableData.dataWithCapacity(size), literalOffset = 0;
  inkAppendNativeRange(result, base, 0, prefix, baseSize);
  position = prefix;
  for (var j = 0; j < copies.length; j++) {
    var copy = copies[j], gap = copy[0] - position;
    inkAppendNativeRange(result, literals, literalOffset, gap, literalSize);
    inkAppendNativeRange(result, base, copy[1], copy[2], baseSize);
    position = copy[0] + copy[2];
    literalOffset += gap;
  }
  inkAppendNativeRange(result, literals, literalOffset, end-position, literalSize);
  inkAppendNativeRange(result, base, baseSize-suffix, suffix, baseSize);
  if (inkMapDataLength(result) !== size) throw new Error('Native handwriting patch did not complete.');
  return result;
}

// Construct a binary plist with the same fixed root class and single NSData
// field as INK_DRAWING_XML_START. The binary envelope accepts the complete
// native payload verbatim, so neither the cache nor an archive-sized Base64
// string passes through JavaScript. The peer cannot supply object references,
// object offsets, classes, or serialized Objective-C objects to this envelope.
function inkCanonicalDrawingFromBytes(bytes, liveDrawing) {
  var size = inkMapDataLength(bytes);
  if (!Number.isSafeInteger(size) || size <= 0 || size > Number.MAX_SAFE_INTEGER - 1024)
    throw new Error('Invalid native drawing length.');
  function uint64(value) {
    var result = new Array(8);
    for (var i = 7; i >= 0; i--) { result[i] = value % 256; value = Math.floor(value / 256); }
    return result;
  }
  function nativeBytes(array) {
    var data = NSData.dataWithStringEncoding(String.fromCharCode.apply(null, array), 5); // ISO Latin-1
    if (inkMapDataLength(data) !== array.length) throw new Error('Could not create the native drawing envelope.');
    return data;
  }
  // Each array is a binary-plist object marker followed by its payload or
  // one-byte object references. Keep the variable-length Data object last.
  var objects = [
    [0xd4,1,2,3,4,5,6,7,8], '$archiver', '$version', '$top', '$objects',
    'NSKeyedArchiver', [0x12,0,1,0x86,0xa0], [0xd1,9,10], [0xa3,11,12,13],
    'root', [0x80,1], '$null', [0xd2,14,15,16,22], [0xd2,17,18,19,20],
    '$class', '$0', [0x80,2], '$classname', '$classes', 'PKDrawing', [0xa2,19,21],
    'NSObject', [0x4f,0x13].concat(uint64(size))
  ];
  var header = [98,112,108,105,115,116,48,48], offsets = [];
  objects.forEach(function (object) {
    offsets.push(header.length);
    if (typeof object === 'string') {
      if (object.length >= 15) header.push(0x5f,0x10,object.length);
      else header.push(0x50 + object.length);
      for (var i = 0; i < object.length; i++) header.push(object.charCodeAt(i));
    } else header.push.apply(header, object);
  });
  var trailer = [];
  offsets.forEach(function (offset) { trailer.push.apply(trailer,uint64(offset)); });
  // Six reserved bytes, offset width, ref width, object count, root, offset-table position.
  trailer = trailer.concat([0,0,0,0,0,0,8,1], uint64(objects.length),uint64(0),uint64(header.length+size));
  var archive = NSMutableData.dataWithCapacity(header.length + size + trailer.length);
  archive.appendData(nativeBytes(header));
  archive.appendData(bytes);
  archive.appendData(nativeBytes(trailer));
  return inkUnarchivePencilDrawing(archive, liveDrawing);
}

function inkFinishCanonicalBody(acc, live, base, meta) {
  if (!acc || !acc.literals || acc.index !== Math.ceil(acc.size / INK_MAP_CHUNK_BYTES) ||
      inkMapDataLength(acc.literals) !== acc.size) throw new Error('Incomplete native drawing transfer.');
  if (meta && meta.copies != null && (!Array.isArray(meta.copies) || meta.copies.length > 256))
    throw new Error('Too many native handwriting copy ranges.');
  var middle = acc.literals;
  acc.literals = null;
  var bytes = inkRebuildCanonicalBytes(base, middle, meta);
  return {bytes:bytes, middle:middle, drawing:inkCanonicalDrawingFromBytes(bytes, live)};
}
