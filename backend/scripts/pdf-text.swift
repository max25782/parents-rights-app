import Foundation
import PDFKit

guard CommandLine.arguments.count == 2, let doc = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1])) else {
  fputs("pdf-open-failed\n", stderr)
  exit(2)
}
for index in 0..<doc.pageCount {
  print(doc.page(at: index)?.string ?? "")
  print("\u{0c}")
}
