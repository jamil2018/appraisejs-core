'use client'

import * as React from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'app-focus inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[0.625rem] border text-sm font-medium transition-[color,background-color,border-color,box-shadow,transform] duration-150 ease-out motion-safe:active:scale-[0.98] motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-[rgb(var(--action-rgb))] text-white hover:bg-[rgb(var(--action-hover-rgb))]',
        destructive: 'border-danger-border bg-danger-surface text-danger hover:bg-danger-surface/80',
        field: 'app-field rounded-lg font-normal',
        outline: 'border-border bg-secondary/50 text-foreground hover:bg-accent hover:text-accent-foreground',
        secondary: 'border-border/70 bg-secondary text-secondary-foreground hover:bg-accent',
        ghost: 'border-transparent bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
        link: 'border-transparent bg-transparent text-foreground underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 px-3 text-xs',
        lg: 'h-9 px-6',
        icon: 'size-9',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

type ButtonProps = Omit<React.ComponentProps<typeof ButtonPrimitive>, 'className'> &
  VariantProps<typeof buttonVariants> & { className?: string }

// Links retain their navigation semantics; Base Button is reserved for actions.
function RenderedButton({ render, ref, ...props }: Omit<ButtonProps, 'nativeButton'>) {
  return useRender({ defaultTagName: 'a', render, ref, state: { disabled: props.disabled ?? false }, props })
}

function Button({ className, variant, size, nativeButton, ...props }: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size }), className)
  return props.render && nativeButton === false ? (
    <RenderedButton className={classes} {...props} />
  ) : (
    <ButtonPrimitive className={classes} nativeButton={nativeButton} {...props} />
  )
}

export { Button, buttonVariants }
export type { ButtonProps }
