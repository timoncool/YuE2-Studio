import { useI18n } from '../context/I18nContext';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import React, { useEffect, useRef } from 'react';
import { CheckCircle, AlertCircle, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info';
export type ToastAction = { label: string; onClick: () => void } | { label: string; detail: string };

interface ToastProps {
    message: string;
    detail?: string;
    showDetails?: boolean;
    type?: ToastType;
    isVisible: boolean;
    onClose: () => void;
    duration?: number;
    /** One step the message offers, such as undoing what it reports. */
    action?: ToastAction;
}

export const Toast: React.FC<ToastProps> = ({
    message,
    detail,
    showDetails = false,
    type = 'success',
    isVisible,
    onClose,
    duration = 3000,
    action,
}) => {
    const { t, language } = useI18n();
    const onCloseRef = useRef(onClose);
    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

    // an error stays until it is closed: it is read, copied and acted on, not glimpsed
    useEffect(() => {
        if (isVisible && duration > 0 && type !== 'error') {
            const timer = setTimeout(() => {
                onCloseRef.current();
            }, action ? Math.max(duration, 10000) : duration);
            return () => clearTimeout(timer);
        }
    }, [isVisible, duration, message, action, type]);

    if (!isVisible) return null;

    const disclosure = action && 'detail' in action ? action : undefined;
    const diagnostic = detail ?? disclosure?.detail;

    const bgColors = {
        success: 'bg-zinc-900 border-green-500/50 text-white',
        error: 'bg-zinc-900 border-red-500/50 text-white',
        info: 'bg-zinc-900 border-blue-500/50 text-white',
    };

    const icons = {
        success: <CheckCircle className="text-green-500" size={20} />,
        error: <AlertCircle className="text-red-500" size={20} />,
        info: <AlertCircle className="text-blue-500" size={20} />,
    };

    return (
        <div className="pointer-events-none fixed inset-x-3 top-3 z-100 flex justify-center sm:top-6">
            <div role={type === 'error' ? 'alert' : 'status'} className={`pointer-events-auto flex max-w-full items-center gap-3 rounded-2xl border px-4 py-3 shadow-2xl ${bgColors[type]} animate-in slide-in-from-top-4 fade-in duration-300 sm:rounded-full sm:px-6 sm:py-4`}>
                {icons[type]}
                <div className="min-w-0 max-h-48 overflow-y-auto wrap-break-word select-text text-sm font-medium">
                    {message}
                    {diagnostic && diagnostic !== message && <details key={diagnostic} open={showDetails} className="mt-1 text-xs text-zinc-300">
                        <summary className="cursor-pointer">{disclosure?.label ?? serviceErrorStrings[language].failureReason_technical}</summary>
                        <p className="whitespace-pre-wrap">{diagnostic}</p>
                    </details>}
                </div>
                {action && 'onClick' in action && (
                    <button type="button" onClick={() => { action.onClick(); onClose(); }} className="shrink-0 rounded-full px-2 py-0.5 text-sm font-bold text-pink-400 hover:bg-white/10">
                        {action.label}
                    </button>
                )}
                <button type="button" onClick={onClose} className="ml-1 shrink-0 rounded-full p-0.5 hover:opacity-70" aria-label={t('closeNotification')}>
                    <X size={16} />
                </button>
            </div>
        </div>
    );
};
