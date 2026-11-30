import { createElement, isValidElement, ReactNode, useRef } from 'react'

import noop from '@/utils/noop'

interface Props<Value> {
  value?: Value
  valueProps?: string
  onChangeProps?: string
  waitTime?: number
  onChange?: (value: Value) => void
  onFormat?: (...args: any[]) => Value
  onGuard?: (value: Value, oldValue: Value) => Promise<void>
  onCatch?: (error: Error) => void
  children: ReactNode
}

export function GuardState<T>(props: Props<T>) {
  const {
    value,
    children,
    valueProps = 'value',
    onChangeProps = 'onChange',
    waitTime = 0, // debounce wait time default 0
    onGuard = noop,
    onCatch = noop,
    onChange = noop,
    onFormat,
  } = props

  const lockRef = useRef(false)
  const saveRef = useRef(value)
  const timeRef = useRef<any>(undefined)

  if (!isValidElement(children)) {
    return children as any
  }

  const childProps = { ...(children.props as Record<string, any>) }

  childProps[valueProps] = value
  childProps[onChangeProps] = async (...args: any[]) => {
    if (lockRef.current) return
    lockRef.current = true

    try {
      const newValue = onFormat ? onFormat(...args) : (args[0] as T)
      onChange(newValue)

      // While a save still waits on its timer, `value` belongs to the same
      // burst and has not been saved, so it must not become the rollback value.
      if (waitTime <= 0 || timeRef.current === undefined) {
        saveRef.current = value
      }

      if (waitTime <= 0) {
        await onGuard(newValue, value!)
        lockRef.current = false
      } else {
        clearTimeout(timeRef.current)
        // The lock guards the save, not the wait: held through the wait it
        // would drop every change that should restart the debounce.
        lockRef.current = false

        timeRef.current = setTimeout(async () => {
          timeRef.current = undefined
          lockRef.current = true
          try {
            await onGuard(newValue, saveRef.current!)
          } catch (err: any) {
            onChange(saveRef.current!)
            onCatch(err)
          } finally {
            lockRef.current = false
          }
        }, waitTime)
      }
    } catch (err: any) {
      onChange(saveRef.current!)
      onCatch(err)
      lockRef.current = false
    }
  }
  const { children: nestedChildren, ...restProps } = childProps

  return createElement(children.type, restProps, nestedChildren)
}
