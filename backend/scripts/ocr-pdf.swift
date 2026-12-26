import AppKit
import Foundation
import PDFKit

/// Рендерит страницы PDF в PNG. Распознавание делает вызывающий код.
let args = CommandLine.arguments
guard args.count == 3 else {
  fputs("usage: ocr-pdf <pdf> <outdir>\n", stderr)
  exit(2)
}

let pdfPath = args[1]
let dir = URL(fileURLWithPath: args[2], isDirectory: true)
guard let doc = PDFDocument(url: URL(fileURLWithPath: pdfPath)) else {
  fputs("pdf-open-failed\n", stderr)
  exit(2)
}

try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

let pageCount = min(doc.pageCount, 6)
for index in 0..<pageCount {
  guard let page = doc.page(at: index) else { continue }
  let bounds = page.bounds(for: .mediaBox)
  let scale: CGFloat = 2
  let image = NSImage(size: NSSize(width: max(bounds.width * scale, 1), height: max(bounds.height * scale, 1)))
  image.lockFocus()
  NSColor.white.set()
  NSRect(origin: .zero, size: image.size).fill()
  if let ctx = NSGraphicsContext.current?.cgContext {
    ctx.scaleBy(x: scale, y: scale)
    page.draw(with: .mediaBox, to: ctx)
  }
  image.unlockFocus()
  guard let tiff = image.tiffRepresentation,
        let bitmap = NSBitmapImageRep(data: tiff),
        let png = bitmap.representation(using: .png, properties: [:]) else { continue }
  let imageURL = dir.appendingPathComponent("page-\(index).png")
  try png.write(to: imageURL)
}
