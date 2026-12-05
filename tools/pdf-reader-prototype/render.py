import sys, verovio, pymupdf
tk = verovio.toolkit()
tk.setOptions({"pageWidth": 1500, "pageHeight": 2000, "scale": 55, "breaks": "auto", "adjustPageHeight": True,
               "header": "none", "footer": "none", "mnumInterval": 1})
tk.loadFile(sys.argv[1])
tk.select(f'{{"measureRange": "{sys.argv[2]}"}}')
tk.redoLayout()
svg = tk.renderToSVG(1)
open(sys.argv[3] + ".svg", "w").write(svg)
doc = pymupdf.open(sys.argv[3] + ".svg")
doc[0].get_pixmap(dpi=110).save(sys.argv[3] + ".png")
print("pages", tk.getPageCount())
