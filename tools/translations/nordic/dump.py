import sys,glob
# dump.py sun|ecl N : the Swedish lines of batch N (i|text, newlines as ⏎)
kind,n=sys.argv[1],int(sys.argv[2])
src={'sun':'/home/claude/sv-translation/sv','ecl':'/home/claude/sv-eclipse/sv'}[kind]
print(open(f'{src}/b{n:02d}.txt',encoding='utf8').read().rstrip('\n'))
