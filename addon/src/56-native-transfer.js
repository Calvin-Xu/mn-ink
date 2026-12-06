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
