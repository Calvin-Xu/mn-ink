import Foundation
import PencilKit

// Bounds in z-order, packed into blocks for cheap rejection of whole writing
// runs. Revisions share untouched blocks. A split stroke only rebuilds its
// own block. No PencilKit hit test is needed for an off-screen stroke.
struct NativeStrokeIndex {
    private struct Block {
        let boxes: [CGRect]
        let bounds: CGRect
        init(_ boxes: [CGRect]) {
            self.boxes = boxes
            bounds = boxes.reduce(.null) { $0.union($1) }
        }
    }
    private static let capacity = 64
    private var blocks: [Block]

    init(_ drawing: PKDrawing) {
        let strokes = drawing.strokes
        var result: [Block] = []
        for from in stride(from: 0, to: strokes.count, by: Self.capacity) {
            result.append(Block(strokes[from..<min(from + Self.capacity, strokes.count)].map(\.renderBounds)))
        }
        blocks = result
    }

    func positions(in rect: CGRect) -> [Int] {
        var result: [Int] = [], first = 0
        for block in blocks {
            if block.bounds.intersects(rect) {
                for (offset, box) in block.boxes.enumerated() where box.intersects(rect) {
                    result.append(first + offset)
                }
            }
            first += block.boxes.count
        }
        return result
    }

    mutating func append(_ stroke: PKStroke) {
        let box = stroke.renderBounds
        if let last = blocks.last, last.boxes.count < Self.capacity {
            blocks[blocks.count - 1] = Block(last.boxes + [box])
        } else { blocks.append(Block([box])) }
    }

    mutating func replace(_ edits: [(Int, [CGRect])]) {
        var next: [Block] = [], at = 0, edit = 0
        for block in blocks {
            let end = at + block.boxes.count
            if edit == edits.count || edits[edit].0 >= end {
                next.append(block)
            } else {
                var boxes: [CGRect] = [], cursor = at
                while edit < edits.count && edits[edit].0 < end {
                    let (slot, newBoxes) = edits[edit]
                    boxes.append(contentsOf: block.boxes[cursor-at..<slot-at])
                    boxes.append(contentsOf: newBoxes)
                    cursor = slot + 1
                    edit += 1
                }
                boxes.append(contentsOf: block.boxes[(cursor-at)...])
                for from in stride(from: 0, to: boxes.count, by: Self.capacity) {
                    next.append(Block(Array(boxes[from..<min(from + Self.capacity, boxes.count)])))
                }
            }
            at = end
        }
        blocks = next
    }
}
