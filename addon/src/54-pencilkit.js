function inkIsPencilDrawing(object) {
  if (!object) return false;
  var name = inkClassName(object);
  return name === 'PKDrawing' || name === 'PKDrawingConcrete';
}

// The helper supplies only Apple's drawing bytes. The add-on constructs every
// class name and object reference in the outer keyed archive itself.
var INK_DRAWING_XML_START = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
  '<key>$archiver</key><string>NSKeyedArchiver</string><key>$version</key><integer>100000</integer>' +
  '<key>$top</key><dict><key>root</key><dict><key>CF$UID</key><integer>1</integer></dict></dict>' +
  '<key>$objects</key><array><string>$null</string><dict><key>$class</key>' +
  '<dict><key>CF$UID</key><integer>2</integer></dict><key>$0</key><data>';
var INK_DRAWING_XML_END = '</data></dict>' +
  '<dict><key>$classname</key><string>PKDrawing</string><key>$classes</key><array>' +
  '<string>PKDrawing</string><string>NSObject</string></array></dict></array></dict></plist>';

// Non-final chunks always end on a three-byte boundary. Concatenating their
// canonical base64 data within the XML <data> element preserves the exact bytes.
function inkDrawingBase64ByteCount(body) {
  if (typeof body !== 'string' || !body.length || body.length % 4 || /[^A-Za-z0-9+/=]/.test(body)) return -1;
  var padding = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0;
  var firstPadding = body.indexOf('=');
  var lastDigit = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(body[body.length - padding - 1]);
  if ((firstPadding !== -1 && firstPadding !== body.length - padding) ||
      (padding === 2 && (lastDigit & 15)) || (padding === 1 && (lastDigit & 3))) return -1;
  return body.length / 4 * 3 - padding;
}

function inkDrawingXMLData(text) {
  if (typeof NSData === 'undefined' || !NSData || typeof NSData.dataWithStringEncoding !== 'function')
    throw new Error('Native drawing decoder unavailable.');
  var data = NSData.dataWithStringEncoding(text, 4);
  if (!data) throw new Error('Could not build the native drawing.');
  return data;
}

function inkUnarchivePencilDrawing(archive, liveDrawing) {
  if (typeof NSKeyedUnarchiver === 'undefined' || !NSKeyedUnarchiver)
    throw new Error('Native drawing decoder unavailable.');
  var cls = typeof PKDrawing !== 'undefined' ? PKDrawing : null;
  if (!cls && inkIsPencilDrawing(liveDrawing) && typeof liveDrawing.classForCoder === 'function') cls = liveDrawing.classForCoder();
  var drawing;
  if (cls) {
    var instance = typeof NSKeyedUnarchiver.alloc === 'function' && NSKeyedUnarchiver.alloc();
    var reader = instance && typeof instance.initForReadingWithData === 'function' && instance.initForReadingWithData(archive);
    if (!reader || typeof reader.setRequiresSecureCoding !== 'function' ||
        typeof reader.decodeObjectOfClassForKey !== 'function' || typeof reader.finishDecoding !== 'function') {
      throw new Error('Secure native drawing decoder unavailable.');
    }
    reader.setRequiresSecureCoding(true);
    try {
      drawing = reader.decodeObjectOfClassForKey(cls, 'root');
    } finally {
      reader.finishDecoding();
    }
  } else {
    // Some JSB versions expose the live drawing as an opaque native object.
    // Only decode our own constant envelope after verifying the host itself
    // supplied this type. Never pass the incoming body directly to a decoder.
    if (!inkIsPencilDrawing(liveDrawing)) throw new Error('Native drawing type unavailable.');
    if (typeof NSKeyedUnarchiver.unarchiveObjectWithData !== 'function') throw new Error('Native drawing decoder unavailable.');
    drawing = NSKeyedUnarchiver.unarchiveObjectWithData(archive);
  }
  if (!inkIsPencilDrawing(drawing)) throw new Error('Native drawing could not be decoded.');
  return drawing;
}
