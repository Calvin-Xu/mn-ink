// A byte patch copies ranges from the verified prior canonical PencilKit data
// and fills the gaps with literal bytes. Inverse records own the overwritten
// bytes. Neither direction retains the source layer.
function inkHistoryByteLength(data) {
  return data ? inkMapDataLength(data) : 0;
}

function inkHistorySameBytes(a,b) {
  if (a === b) return true;
  return !!a && !!b && inkHistoryByteLength(a) === inkHistoryByteLength(b) &&
    (typeof a.isEqualToData === 'function' ? a.isEqualToData(b) : NSSet.setWithObject(a).containsObject(b));
}

function inkHistoryLiteralBuffer() {
  return NSMutableData.dataWithCapacity(0);
}

function inkHistoryCopySlice(output, source, start, length) {
  if (length) inkAppendNativeRange(output, source, start, length, inkHistoryByteLength(source));
}

function inkHistoryCopyRanges(baseSize, nextSize, meta) {
  var prefix = meta.prefix, suffix = meta.suffix, cursor = prefix, ranges = [];
  if (!Number.isSafeInteger(prefix) || !Number.isSafeInteger(suffix) ||
      prefix < 0 || suffix < 0 || prefix + suffix > Math.min(baseSize, nextSize) || meta.fullSize !== nextSize)
    throw new Error('Invalid native history copy boundaries.');
  if (prefix) ranges.push([0,0,prefix]);
  (meta.copies || []).forEach(function (r) {
    if (!Array.isArray(r) || r.length !== 3 || !r.every(Number.isSafeInteger) ||
        r[2] <= 0 || r[0] < cursor || r[1] < 0 || r[1] > baseSize - r[2] ||
        r[0] > nextSize - suffix - r[2]) throw new Error('Invalid native history copy range.');
    ranges.push([r[0],r[1],r[2]]);
    cursor = r[0] + r[2];
  });
  if (suffix) ranges.push([nextSize-suffix,baseSize-suffix,suffix]);
  return ranges;
}

function inkHistoryInverseCopies(ranges) {
  // A source range can be copied multiple times or in a different order.
  // Recover each old byte from any surviving occurrence.
  var sorted = ranges.map(function (r) { return [r[1], r[0], r[2]]; });
  sorted.sort(function (a,b) { return a[0] - b[0]; });
  var covered = 0, inverse = [];
  sorted.forEach(function (r) {
    var skip = Math.max(0, covered - r[0]);
    if (skip >= r[2]) return;
    inverse.push([r[0]+skip,r[1]+skip,r[2]-skip]);
    covered = r[0]+r[2];
  });
  return inverse;
}

function inkHistoryByteScript(baseSize, size, copies, source, literals) {
  if (!literals) {
    literals = inkHistoryLiteralBuffer();
    var cursor = 0;
    copies.forEach(function (r) {
      inkHistoryCopySlice(literals, source, cursor, r[0]-cursor);
      cursor = r[0]+r[2];
    });
    inkHistoryCopySlice(literals, source, cursor, size-cursor);
  }
  return {baseSize:baseSize, meta:{prefix:0,suffix:0,fullSize:size,copies:copies}, literals:literals};
}

// The caller gives the registration code both canonical buffers transiently.
// Byte history captures only replacement literals and the current cursor.
function inkMakeByteHistory(before, after, meta, literals) {
  var change = {codec:'bytes', base:before, next:after}, b = inkHistoryByteLength(before), n = inkHistoryByteLength(after);
  if (!before || !after || !meta) return change;
  var forward = inkHistoryCopyRanges(b, n, meta), reverse = inkHistoryInverseCopies(forward);
  function count(size, copies) { return copies.reduce(function (sum, r) { return sum - r[2]; }, size); }
  var f = count(n, forward), r = count(b, reverse);
  if (literals && inkHistoryByteLength(literals) !== f) throw new Error('Invalid native history literal size.');
  // A single incompressible replacement can span essentially the whole file.
  // Use the existing cold snapshot rule instead of allocating both literal streams.
  if (f + r > INK_NATIVE_HISTORY_BYTES) return change;
  change.patch = {forward:inkHistoryByteScript(b,n,forward,after,literals),
    reverse:inkHistoryByteScript(n,b,reverse,before,null), bytes:f+r};
  return change;
}

function inkHistoryBytePieces(script) {
  var pieces = [], cursor = 0, literal = 0;
  function gap(end) {
    if (end > cursor) {
      pieces.push({at:cursor, end:end, offset:literal, bytes:script.literals});
      literal += end - cursor;
    }
  }
  script.meta.copies.forEach(function (r) {
    gap(r[0]);
    pieces.push({at:r[0],end:r[0]+r[2],offset:r[1],bytes:null});
    cursor = r[0]+r[2];
  });
  gap(script.meta.fullSize);
  return pieces;
}

function inkComposeByteScripts(first, second) {
  if (first.meta.fullSize !== second.baseSize) throw new Error('Native byte history edits do not join.');
  var a = inkHistoryBytePieces(first), b = inkHistoryBytePieces(second), copies = [], at = 0;
  var literals = inkHistoryLiteralBuffer();
  function emit(piece, skip, n) {
    var offset = piece.offset + skip;
    if (piece.bytes) inkHistoryCopySlice(literals, piece.bytes, offset, n);
    else {
      var tail = copies[copies.length-1];
      if (tail && tail[0]+tail[2] === at && tail[1]+tail[2] === offset) tail[2] += n;
      else copies.push([at,offset,n]);
    }
    at += n;
  }
  b.forEach(function (piece) {
    var size = piece.end - piece.at;
    if (piece.bytes) { emit(piece,0,size); return; }
    // The second script can copy ranges in any order from the first.
    var lo = 0, hi = a.length, pos = piece.offset;
    while (lo < hi) {
      var mid = Math.floor((lo+hi)/2);
      if (a[mid].end <= pos) lo = mid+1;
      else hi = mid;
    }
    while (size) {
      var sub = a[lo++], n = Math.min(size, sub.end-pos);
      emit(sub,pos-sub.at,n);
      pos += n; size -= n;
    }
  });
  return inkHistoryByteScript(first.baseSize, second.meta.fullSize, copies, null, literals);
}

function inkComposeBytePatches(first, second) {
  var forward = inkComposeByteScripts(first.forward, second.forward);
  var reverse = inkComposeByteScripts(second.reverse, first.reverse);
  return {forward:forward, reverse:reverse,
    bytes:inkHistoryByteLength(forward.literals)+inkHistoryByteLength(reverse.literals)};
}
