import { useEffect } from 'react'
import { useAppContext } from '@/lib/store'

export function StatusBar({
  onRefreshStatus,
}: {
  onOpenCoreManage?: () => void
  onOpenSettings?: () => void
  onRefreshStatus: () => void
  onOpenUpdate?: (core: string) => void
  onLogout?: () => void
}) {
  const { state } = useAppContext()

  useEffect(() => {
    const onRefresh = () => onRefreshStatus()
    window.addEventListener('xkeen-refresh-status', onRefresh)
    return () => window.removeEventListener('xkeen-refresh-status', onRefresh)
  }, [onRefreshStatus])

  useEffect(() => {
    const interval = setInterval(() => {
      if (state.serviceStatus !== 'pending') onRefreshStatus()
    }, 15000)
    return () => clearInterval(interval)
  }, [state.serviceStatus, onRefreshStatus])

  return null
}
