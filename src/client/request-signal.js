import {useLayoutEffect,useMemo} from 'react';

// Replaced screens and account contexts must not apply late responses.
export function useRequestSignal(key){
  const controller=useMemo(()=>new AbortController(),[key]);
  useLayoutEffect(()=>()=>controller.abort(),[controller]);
  return controller.signal;
}
