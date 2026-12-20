import EquanimityShell

def main (args : List String) : IO UInt32 :=
  EquanimityShell.Trampoline.run args
