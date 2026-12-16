"""Recognize only a verified atomic replacement for a single safe retry."""
def adapt(s):
    old='export async function readReceiptFile(path) {'
    if s.count(old)!=1: raise ValueError('RECEIPT_CONTEXT_DRIFT')
    s=s.replace(old,'export async function readReceiptFile(path, {recognizeReplace=false,openFile=open}={}) {')
    s=s.replace('const file = await open(path, constants.O_RDONLY','const file = await openFile(path, constants.O_RDONLY')
    old="    if (!actual.isFile() || actual.dev !== before.dev || actual.ino !== before.ino || actual.size !== before.size) invalid('RECEIPT_FILE_CHANGED');"
    new="""    if (!actual.isFile()) invalid('RECEIPT_FILE_CHANGED');
    if (actual.dev !== before.dev || actual.ino !== before.ino) {
      const current=recognizeReplace ? await lstat(path) : null;
      if (current?.isFile() && actual.dev===before.dev && actual.dev===current.dev &&
          actual.ino===current.ino && actual.uid===before.uid && actual.gid===before.gid &&
          actual.mode===before.mode && actual.nlink===1 && current.size===actual.size &&
          actual.size>=2 && actual.size<=1_000_000) invalid('RECEIPT_ATOMIC_REPLACEMENT');
      invalid('RECEIPT_FILE_CHANGED');
    }
    if(actual.size!==before.size) invalid('RECEIPT_FILE_CHANGED');"""
    if s.count(old)!=1: raise ValueError('RECEIPT_CONTEXT_DRIFT')
    s=s.replace(old,new)
    marker='    if (bytes.length !== before.size || after.size !== before.size'
    s=s.replace(marker,"""    if (recognizeReplace && before.nlink===1 && after.nlink===0 && bytes.length===before.size &&
        after.size===before.size && after.mtimeMs===before.mtimeMs) {
      const current=await lstat(path);
      if(current.isFile() && current.dev===before.dev && current.ino!==before.ino &&
         current.mode===before.mode && current.uid===before.uid && current.gid===before.gid &&
         current.nlink===1 && current.size>=2 && current.size<=1_000_000) invalid('RECEIPT_ATOMIC_REPLACEMENT');
      invalid('RECEIPT_FILE_CHANGED');
    }
"""+marker)
    return s
