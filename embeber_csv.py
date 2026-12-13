#!/usr/bin/env python3
"""Uso: python3 embeber_csv.py data/NUEVO.csv  -> reemplaza el corte embebido en lotes.html"""
import re, sys
csv = open(sys.argv[1], encoding='utf-8-sig').read().replace('</script', '<\\/script')
html = open('lotes.html', encoding='utf-8').read()
html = re.sub(r'(<script type="text/plain" id="csv-embebido">).*?(</script>)',
              lambda m: m.group(1) + csv + m.group(2), html, count=1, flags=re.S)
open('lotes.html', 'w', encoding='utf-8').write(html)
print('OK')
