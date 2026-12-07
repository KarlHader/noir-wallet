import { useState, useCallback, useEffect, useRef } from 'react'
import { didCredentialSessionEnd } from '@/core/wallet/credential-session-state'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../components/ui/dialog'

export interface OpenModalOptions<T = any> {
  title?: string
  body: (resolve: (value: T) => void, close: () => void) => React.ReactNode
  position?: React.ComponentProps<typeof DialogContent>['position']
  showCloseButton?: boolean
  lang?: string
  closeLabel?: string
  className?: string
  scroll?: React.ComponentProps<typeof DialogContent>['scroll']
  fixedHeight?: boolean
}

interface ModalConfig extends Omit<OpenModalOptions, 'body'> {
  id: string
  body: React.ReactNode
  resolve: (value: any) => void
}

let globalOpenModal: (<T>(options: OpenModalOptions<T>) => Promise<T>) | null = null

export function ModalProvider({ children }: { children: React.ReactNode }) {
  const [modals, setModals] = useState<ModalConfig[]>([])
  const pending = useRef(new Map<string, () => void>())

  const openModalFn = useCallback(<T,>(options: OpenModalOptions<T>): Promise<T> => {
    return new Promise(resolve => {
      const id = `modal-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`

      const close = () => {
        pending.current.delete(id)
        setModals(prev => prev.filter(m => m.id !== id))
        resolve(undefined as T)
      }

      const handleResolve = (value: T) => {
        resolve(value)
        close()
      }

      pending.current.set(id, close)

      setModals(prev => [
        ...prev,
        {
          id,
          title: options.title,
          position: options.position || 'bottom',
          showCloseButton: options.showCloseButton !== false,
          lang: options.lang,
          closeLabel: options.closeLabel,
          className: options.className,
          scroll: options.scroll,
          fixedHeight: options.fixedHeight,
          body: options.body(handleResolve, close),
          resolve: handleResolve
        }
      ])
    })
  }, [])

  useEffect(() => {
    const dismiss = () => {
      for (const close of pending.current.values()) close()
    }
    const handleSessionChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (didCredentialSessionEnd(changes, areaName)) dismiss()
    }
    chrome.storage.onChanged.addListener(handleSessionChange)
    return () => {
      chrome.storage.onChanged.removeListener(handleSessionChange)
      dismiss()
    }
  }, [])

  useEffect(() => {
    globalOpenModal = openModalFn
    return () => {
      globalOpenModal = null
    }
  }, [openModalFn])

  return (
    <>
      {children}
      {modals.map(modal => (
        <Dialog
          key={modal.id}
          open
          onOpenChange={(open: boolean) => {
            if (!open) {
              modal.resolve(undefined)
            }
          }}
        >
          <DialogContent
            position={modal.position}
            showCloseButton={modal.showCloseButton}
            lang={modal.lang}
            closeLabel={modal.closeLabel}
            className={modal.className}
            scroll={modal.scroll}
            fixedHeight={modal.fixedHeight}
          >
            {modal.title && (
              <DialogHeader>
                <DialogTitle>{modal.title}</DialogTitle>
                <DialogDescription lang="en" className="sr-only">
                  Modal dialog
                </DialogDescription>
              </DialogHeader>
            )}
            {!modal.title && (
              <DialogDescription lang="en" className="sr-only">
                Modal dialog
              </DialogDescription>
            )}
            {modal.body}
          </DialogContent>
        </Dialog>
      ))}
    </>
  )
}

export function openModal<T = any>(options: OpenModalOptions<T>): Promise<T> {
  if (!globalOpenModal) {
    throw new Error('Modal system not initialized. Wrap your app with ModalProvider.')
  }
  return globalOpenModal(options)
}
