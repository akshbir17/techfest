import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  XCircle,
  Search,
  ShieldCheck,
  Users,
  Sparkles,
  RefreshCw,
  Home,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  QrCode,
} from 'lucide-react';
import { parseQrPayload, buildPassQrUrl } from '../utils/qrPass';

const SAMPLE_LOCAL_PASS = {
  uniqueId: 'SPEC-24HO-TEST01',
  eventName: '24-Hour Hackathon',
  participantName: 'Demo Team Lead',
  email: 'demo@spectrum10.test',
  phone: '9876543210',
  college: 'Guru Nanak Dev Engineering College, Bidar',
  teamName: 'CyberKnights (Local Demo)',
  teamMembers: [
    { name: 'Member Two', phone: '9876543211' },
    { name: 'Member Three', phone: '9876543212' },
  ],
  theme: 'Open Innovation',
  accommodation: 'Yes',
  amount: 500,
  orderId: 'order_local_demo_001',
  paymentId: 'pay_local_demo_001',
  paymentStatus: 'paid',
};

const CheckInPage = () => {
  const [searchParams] = useSearchParams();
  const [pin, setPin] = useState(() => sessionStorage.getItem('spectrum_checkin_pin') || '');
  const [passkeyInput, setPasskeyInput] = useState('');
  const [showPasskey, setShowPasskey] = useState(false);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [isUnlocking, setIsUnlocking] = useState(false);

  const [manualQuery, setManualQuery] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  // Camera scanner state
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);

  // Local test QR helper state
  const [sampleQrUrl, setSampleQrUrl] = useState('');
  const [checkedInLocalMap, setCheckedInLocalMap] = useState({});
  const [dbSyncWarning, setDbSyncWarning] = useState('');
  const [isSyncingList, setIsSyncingList] = useState(false);
  const [showClearPrompt, setShowClearPrompt] = useState(false);
  const [clearPinInput, setClearPinInput] = useState('');
  const [clearError, setClearError] = useState('');
  const [isClearingList, setIsClearingList] = useState(false);
  const [verifiedHistory, setVerifiedHistory] = useState(() => {
    try {
      const saved = localStorage.getItem('spectrum_verified_checkins');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const isLocalhost = import.meta.env.DEV;

  const upsertVerifiedHistory = useCallback((rec, checkedAtOverride = null) => {
    if (!rec || !rec.uniqueId) return;
    setVerifiedHistory((prev) => {
      const existing = prev.find((item) => item.uniqueId === rec.uniqueId);
      const entry = {
        ...rec,
        verifiedAt: existing?.verifiedAt || new Date().toISOString(),
        checkedInAt: checkedAtOverride || rec.checkedInAt || existing?.checkedInAt || null,
      };
      const next = [entry, ...prev.filter((item) => item.uniqueId !== rec.uniqueId)];
      try {
        localStorage.setItem('spectrum_verified_checkins', JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  }, []);

  const stopCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraActive(false);
  }, []);

  const verifyPassPayload = useCallback(
    async (payload, action = 'verify') => {
      setIsVerifying(true);
      setErrorMsg('');

      // Localhost demo pass shortcut so user can test full flow even without local Supabase secrets
      if (isLocalhost && payload?.order_id === SAMPLE_LOCAL_PASS.orderId) {
        const checkedAt =
          action === 'mark_checkin'
            ? new Date().toISOString()
            : checkedInLocalMap[SAMPLE_LOCAL_PASS.uniqueId] || null;
        if (action === 'mark_checkin') {
          setCheckedInLocalMap((prev) => ({ ...prev, [SAMPLE_LOCAL_PASS.uniqueId]: checkedAt }));
        }
        setScanResult({
          valid: true,
          tokenVerified: true,
          isDemo: true,
          record: { ...SAMPLE_LOCAL_PASS, checkedInAt: checkedAt },
        });
        upsertVerifiedHistory(SAMPLE_LOCAL_PASS, checkedAt);
        setIsVerifying(false);
        return;
      }

      try {
        const res = await fetch('/api/checkin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            pin,
            action,
          }),
        });
        const data = await res.json();

        if (res.status === 401 && data.requiresPin) {
          setIsUnlocked(false);
          sessionStorage.removeItem('spectrum_checkin_pin');
          setUnlockError(data.error || 'Invalid Organizer Passkey.');
          setScanResult(null);
          return;
        }

        if (!res.ok) {
          setScanResult(data.record ? data : { valid: false, error: data.error });
          setErrorMsg(data.error || 'Verification failed.');
        } else {
          const stampedAt =
            action === 'mark_checkin'
              ? data.record?.checkedInAt || new Date().toISOString()
              : data.record?.checkedInAt || null;
          if (action === 'mark_checkin' && data.record?.uniqueId) {
            setCheckedInLocalMap((prev) => ({
              ...prev,
              [data.record.uniqueId]: stampedAt,
            }));
            if (data.persistedInDb === false) {
              setDbSyncWarning(
                'Saved on this device only. Add the checked_in_at column in Supabase to sync across all organizer phones.'
              );
            } else {
              setDbSyncWarning('');
            }
          }
          if (data.valid && data.record) {
            upsertVerifiedHistory(data.record, stampedAt);
          }
          setScanResult(data);
        }
      } catch (err) {
        console.error('Check-in verify error:', err);
        setErrorMsg('Network error while verifying pass. Check connection and try again.');
      } finally {
        setIsVerifying(false);
      }
    },
    [pin, isLocalhost, checkedInLocalMap, upsertVerifiedHistory]
  );

  const verifyPasskey = useCallback(
    async (candidatePin) => {
      const cleanPin = String(candidatePin || '').trim();
      if (!cleanPin) {
        setUnlockError('Please enter the Organizer Passkey.');
        return false;
      }
      setIsUnlocking(true);
      setUnlockError('');

      try {
        const res = await fetch('/api/checkin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'unlock', pin: cleanPin }),
        });

        // In plain Vite local dev (`npm run dev`), /api/checkin isn't mounted (returns 404)
        if (isLocalhost && res.status === 404) {
          if (cleanPin === 'mangoice') {
            sessionStorage.setItem('spectrum_checkin_pin', cleanPin);
            setPin(cleanPin);
            setIsUnlocked(true);
            return true;
          }
          setUnlockError('Invalid Organizer Passkey.');
          return false;
        }

        const data = await res.json();
        if (res.ok && data.unlocked) {
          sessionStorage.setItem('spectrum_checkin_pin', cleanPin);
          setPin(cleanPin);
          setIsUnlocked(true);
          return true;
        }

        sessionStorage.removeItem('spectrum_checkin_pin');
        setIsUnlocked(false);
        setUnlockError(data.error || 'Invalid Organizer Passkey.');
        return false;
      } catch {
        if (isLocalhost && cleanPin === 'mangoice') {
          sessionStorage.setItem('spectrum_checkin_pin', cleanPin);
          setPin(cleanPin);
          setIsUnlocked(true);
          return true;
        }
        setUnlockError('Could not verify passkey. Check connection and try again.');
        return false;
      } finally {
        setIsUnlocking(false);
      }
    },
    [isLocalhost]
  );

  // Auto-unlock if organizer already unlocked in this session
  useEffect(() => {
    const saved = sessionStorage.getItem('spectrum_checkin_pin');
    if (saved) {
      verifyPasskey(saved);
    }
  }, [verifyPasskey]);

  // Auto-verify if opened via QR link (e.g. phone native camera app) once unlocked
  useEffect(() => {
    if (!isUnlocked) return;
    const order_id = searchParams.get('order_id') || '';
    const payment_id = searchParams.get('payment_id') || '';
    const unique_id = searchParams.get('unique_id') || '';
    const token = searchParams.get('token') || '';
    if (order_id || unique_id) {
      verifyPassPayload({ order_id, payment_id, unique_id, token });
    }
  }, [isUnlocked, searchParams, verifyPassPayload]);

  const fetchCheckedInList = useCallback(async () => {
    if (!isUnlocked || !pin) return;
    setIsSyncingList(true);
    try {
      const r = await fetch('/api/checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list', pin }),
      });
      if (!r.ok) return;
      const data = await r.json();
      if (data?.records?.length) {
        data.records.forEach((rec) => upsertVerifiedHistory(rec, rec.checkedInAt));
      }
    } catch {
      // Ignore transient network errors during background sync
    } finally {
      setIsSyncingList(false);
    }
  }, [isUnlocked, pin, upsertVerifiedHistory]);

  // Sync checked-in list from server once unlocked and poll every 6s for multi-device sync
  useEffect(() => {
    if (!isUnlocked || !pin) return;
    fetchCheckedInList();
    const intervalId = setInterval(fetchCheckedInList, 6000);
    return () => clearInterval(intervalId);
  }, [isUnlocked, pin, fetchCheckedInList]);

  // Cleanup camera on unmount
  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const startCamera = async () => {
    setCameraError('');
    setScanResult(null);
    setErrorMsg('');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera access is not supported in this browser or requires HTTPS / localhost.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setIsCameraActive(true);

      // Wait a tick for video element to mount
      requestAnimationFrame(() => {
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        videoRef.current.setAttribute('playsinline', 'true');
        videoRef.current.play().catch(() => {});

        const scanFrame = () => {
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (!video || !canvas || !streamRef.current) return;

          if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imageData.data, imageData.width, imageData.height, {
              inversionAttempts: 'dontInvert',
            });

            if (code && code.data) {
              const parsed = parseQrPayload(code.data);
              if (parsed) {
                stopCamera();
                verifyPassPayload(parsed);
                return;
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      });
    } catch (err) {
      console.error('Camera start error:', err);
      setCameraError('Could not open camera. Please grant camera permission or use manual search below.');
      stopCamera();
    }
  };

  const handleManualSubmit = (e) => {
    e.preventDefault();
    const parsed = parseQrPayload(manualQuery);
    if (!parsed) {
      setErrorMsg('Enter a Registration ID (SPEC-...), Team Name, Email, or Phone.');
      return;
    }
    stopCamera();
    verifyPassPayload(parsed);
  };

  const handleUnlockSubmit = (e) => {
    e.preventDefault();
    verifyPasskey(passkeyInput);
  };

  const handleLockPortal = () => {
    stopCamera();
    sessionStorage.removeItem('spectrum_checkin_pin');
    setPin('');
    setPasskeyInput('');
    setIsUnlocked(false);
    setScanResult(null);
    setErrorMsg('');
  };

  const handleClearListConfirm = async (e) => {
    e.preventDefault();
    const cleanClearPin = String(clearPinInput || '').trim();
    if (!cleanClearPin) {
      setClearError('Please enter the Organizer Passkey.');
      return;
    }
    setIsClearingList(true);
    setClearError('');
    try {
      const res = await fetch('/api/checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear_all', pin: cleanClearPin }),
      });

      if (isLocalhost && res.status === 404) {
        if (cleanClearPin === 'mangoice') {
          setVerifiedHistory([]);
          setCheckedInLocalMap({});
          localStorage.removeItem('spectrum_verified_checkins');
          setShowClearPrompt(false);
          setClearPinInput('');
          return;
        }
        setClearError('Invalid Organizer Passkey.');
        return;
      }

      const data = await res.json();
      if (res.ok && data.cleared) {
        setVerifiedHistory([]);
        setCheckedInLocalMap({});
        localStorage.removeItem('spectrum_verified_checkins');
        setShowClearPrompt(false);
        setClearPinInput('');
        setScanResult((prev) =>
          prev?.record ? { ...prev, record: { ...prev.record, checkedInAt: null } } : prev
        );
      } else {
        setClearError(data.error || 'Invalid Organizer Passkey.');
      }
    } catch {
      setClearError('Failed to clear list. Check connection and try again.');
    } finally {
      setIsClearingList(false);
    }
  };

  const handleGenerateSampleQr = async () => {
    if (sampleQrUrl) {
      setSampleQrUrl('');
      return;
    }
    const url = buildPassQrUrl({
      orderId: SAMPLE_LOCAL_PASS.orderId,
      paymentId: SAMPLE_LOCAL_PASS.paymentId,
      uniqueId: SAMPLE_LOCAL_PASS.uniqueId,
      token: 'local_demo_token',
    });
    const dataUrl = await QRCode.toDataURL(url, { width: 220, margin: 2 });
    setSampleQrUrl(dataUrl);
  };

  const record = scanResult?.record;
  const isCheckedIn = Boolean(record?.checkedInAt || (record?.uniqueId && checkedInLocalMap[record.uniqueId]));

  return (
    <main
      style={{
        minHeight: '100vh',
        padding: 'calc(var(--nav-height) + 1.5rem) 1rem 3.5rem',
        maxWidth: '680px',
        margin: '0 auto',
        position: 'relative',
        zIndex: 10,
      }}
    >
      {/* Header */}
      <div style={{ textAlign: 'center', marginBottom: '1.75rem' }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.3rem 0.85rem',
            borderRadius: '999px',
            background: 'rgba(211, 47, 47, 0.14)',
            border: '1px solid rgba(211, 47, 47, 0.45)',
            color: '#d32f2f',
            fontFamily: 'var(--font-heading)',
            fontSize: '0.7rem',
            fontWeight: 800,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
            marginBottom: '0.75rem',
          }}
        >
          <ShieldCheck size={14} /> Organizer Gate Portal
        </div>

        <h1
          style={{
            fontFamily: 'var(--font-heading)',
            fontSize: 'clamp(1.65rem, 5vw, 2.35rem)',
            fontWeight: 900,
            color: 'var(--color-star-white)',
            letterSpacing: '0.06em',
            margin: '0 0 0.4rem 0',
          }}
        >
          PASS <span style={{ color: '#d32f2f' }}>CHECK-IN</span> SCANNER
        </h1>
        <p style={{ margin: 0, fontSize: '0.88rem', color: 'rgba(244, 234, 204, 0.72)' }}>
          Scan participant QR codes with your phone camera or search by Registration ID / Team / Phone.
        </p>
      </div>

      {/* Passkey Lock Screen OR Main Scanner Card */}
      {!isUnlocked ? (
        <form
          onSubmit={handleUnlockSubmit}
          style={{
            background: 'linear-gradient(160deg, rgba(18, 10, 12, 0.94) 0%, rgba(8, 8, 8, 0.98) 100%)',
            border: '1px solid rgba(211, 47, 47, 0.45)',
            borderRadius: '12px',
            padding: '1.75rem 1.35rem',
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.7), 0 0 24px rgba(211, 47, 47, 0.14)',
            display: 'flex',
            flexDirection: 'column',
            gap: '1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <div
              style={{
                width: '2.4rem',
                height: '2.4rem',
                borderRadius: '8px',
                background: 'rgba(211, 47, 47, 0.16)',
                border: '1px solid rgba(211, 47, 47, 0.45)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#d32f2f',
                flexShrink: 0,
              }}
            >
              <Lock size={18} />
            </div>
            <div>
              <div
                style={{
                  fontFamily: 'var(--font-heading)',
                  fontSize: '0.92rem',
                  fontWeight: 800,
                  letterSpacing: '0.08em',
                  color: 'var(--color-star-white)',
                }}
              >
                ORGANIZER PASSKEY REQUIRED
              </div>
              <div style={{ fontSize: '0.78rem', color: 'rgba(244, 234, 204, 0.65)' }}>
                Enter the organizer passkey to unlock the QR scanner and verified roster.
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid rgba(244, 234, 204, 0.2)',
              borderRadius: '6px',
              padding: '0.65rem 0.85rem',
            }}
          >
            <input
              type={showPasskey ? 'text' : 'password'}
              value={passkeyInput}
              onChange={(e) => setPasskeyInput(e.target.value)}
              placeholder="Enter Organizer Passkey"
              autoFocus
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                color: 'var(--color-star-white)',
                fontSize: '0.95rem',
                outline: 'none',
              }}
            />
            <button
              type="button"
              onClick={() => setShowPasskey((prev) => !prev)}
              aria-label={showPasskey ? 'Hide passkey' : 'Show passkey'}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'rgba(244, 234, 204, 0.65)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                padding: '0.15rem',
              }}
            >
              {showPasskey ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>

          {unlockError && (
            <div
              style={{
                padding: '0.65rem 0.85rem',
                borderRadius: '6px',
                background: 'rgba(211, 47, 47, 0.14)',
                border: '1px solid rgba(211, 47, 47, 0.45)',
                color: '#ff8a8a',
                fontSize: '0.82rem',
              }}
            >
              {unlockError}
            </div>
          )}

          <button
            type="submit"
            disabled={isUnlocking}
            className="neon-button"
            style={{
              width: '100%',
              padding: '0.88rem 1.25rem',
              fontSize: '0.86rem',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.55rem',
            }}
          >
            <Unlock size={17} />
            <span>{isUnlocking ? 'UNLOCKING...' : 'UNLOCK CHECK-IN PORTAL'}</span>
          </button>
        </form>
      ) : (
        <>
          {/* Main Scanner Card */}
          <div
            style={{
              background: 'linear-gradient(160deg, rgba(18, 10, 12, 0.94) 0%, rgba(8, 8, 8, 0.98) 100%)',
              border: '1px solid rgba(211, 47, 47, 0.45)',
              borderRadius: '12px',
              padding: '1.35rem',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.7), 0 0 24px rgba(211, 47, 47, 0.14)',
              display: 'flex',
              flexDirection: 'column',
              gap: '1.15rem',
            }}
          >
            {/* Top Unlocked Status + Lock Button */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
              <span style={{ fontSize: '0.72rem', color: '#34d399', fontWeight: 700, letterSpacing: '0.08em' }}>
                ● ORGANIZER ACCESS UNLOCKED
              </span>
              <button
                type="button"
                onClick={handleLockPortal}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.28rem 0.65rem',
                  borderRadius: '4px',
                  background: 'rgba(255, 255, 255, 0.05)',
                  border: '1px solid rgba(244, 234, 204, 0.2)',
                  color: 'rgba(244, 234, 204, 0.75)',
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Lock size={12} /> Lock Portal
              </button>
            </div>

        {/* Camera Controls & Viewfinder */}
        <div>
          <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={isCameraActive ? stopCamera : startCamera}
              className="neon-button"
              style={{
                flex: '1 1 200px',
                padding: '0.85rem 1.25rem',
                fontSize: '0.86rem',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.55rem',
              }}
            >
              {isCameraActive ? <CameraOff size={18} /> : <Camera size={18} />}
              <span>{isCameraActive ? 'STOP CAMERA' : 'OPEN PHONE CAMERA SCANNER'}</span>
            </button>

            {isLocalhost && (
              <button
                type="button"
                onClick={handleGenerateSampleQr}
                style={{
                  padding: '0.85rem 1rem',
                  borderRadius: '4px',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid rgba(212, 175, 55, 0.45)',
                  color: '#d4af37',
                  fontFamily: 'var(--font-heading)',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                }}
              >
                <QrCode size={15} />
                <span>{sampleQrUrl ? 'Hide Test QR' : 'Test QR'}</span>
              </button>
            )}
          </div>

          {/* Localhost Test QR Preview */}
          {sampleQrUrl && (
            <div
              style={{
                marginTop: '0.9rem',
                padding: '0.9rem',
                borderRadius: '8px',
                background: 'rgba(212, 175, 55, 0.08)',
                border: '1px dashed rgba(212, 175, 55, 0.45)',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: '0.76rem', color: '#d4af37', fontWeight: 700, marginBottom: '0.5rem' }}>
                LOCAL TEST QR — Scan with phone or click Verify Demo Pass below
              </div>
              <img
                src={sampleQrUrl}
                alt="Sample Test QR"
                style={{ width: '150px', height: '150px', background: '#fff', padding: '6px', borderRadius: '6px', margin: '0 auto 0.65rem', display: 'block' }}
              />
              <button
                type="button"
                onClick={() => verifyPassPayload({ order_id: SAMPLE_LOCAL_PASS.orderId, unique_id: SAMPLE_LOCAL_PASS.uniqueId })}
                style={{
                  padding: '0.45rem 0.9rem',
                  borderRadius: '4px',
                  background: 'rgba(16, 185, 129, 0.16)',
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  color: '#34d399',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Simulate Scanning This QR
              </button>
            </div>
          )}

          {/* Live Camera Video Viewfinder */}
          {isCameraActive && (
            <div
              style={{
                marginTop: '1rem',
                position: 'relative',
                borderRadius: '10px',
                overflow: 'hidden',
                border: '2px solid #d32f2f',
                background: '#000',
                aspectRatio: '4 / 3',
                maxHeight: '340px',
                width: '100%',
              }}
            >
              <video
                ref={videoRef}
                muted
                playsInline
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
              {/* Scanning reticle overlay */}
              <div
                style={{
                  position: 'absolute',
                  inset: '16%',
                  border: '2px solid rgba(211, 47, 47, 0.85)',
                  borderRadius: '10px',
                  boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.38)',
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  bottom: '0.65rem',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  background: 'rgba(8, 8, 8, 0.85)',
                  padding: '0.28rem 0.75rem',
                  borderRadius: '999px',
                  fontSize: '0.72rem',
                  color: '#f4eacc',
                  letterSpacing: '0.08em',
                }}
              >
                Align QR code inside the frame
              </div>
            </div>
          )}
          <canvas ref={canvasRef} style={{ display: 'none' }} />

          {cameraError && (
            <div
              style={{
                marginTop: '0.75rem',
                padding: '0.75rem',
                borderRadius: '6px',
                background: 'rgba(211, 47, 47, 0.12)',
                border: '1px solid rgba(211, 47, 47, 0.45)',
                color: '#ff8a8a',
                fontSize: '0.82rem',
              }}
            >
              {cameraError}
            </div>
          )}
        </div>

        {/* Manual Fallback Search */}
        <form onSubmit={handleManualSubmit} style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
          <input
            type="text"
            value={manualQuery}
            onChange={(e) => setManualQuery(e.target.value)}
            placeholder="Manual lookup: SPEC-24HO-..., Team Name, Phone, or Email"
            style={{
              flex: '1 1 220px',
              padding: '0.75rem 0.9rem',
              borderRadius: '6px',
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid rgba(244, 234, 204, 0.2)',
              color: 'var(--color-star-white)',
              fontSize: '0.88rem',
              outline: 'none',
            }}
          />
          <button
            type="submit"
            disabled={isVerifying}
            style={{
              padding: '0.75rem 1.15rem',
              borderRadius: '6px',
              background: 'rgba(211, 47, 47, 0.18)',
              border: '1px solid #d32f2f',
              color: 'var(--color-star-white)',
              fontFamily: 'var(--font-heading)',
              fontSize: '0.78rem',
              fontWeight: 700,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
            }}
          >
            <Search size={15} />
            <span>{isVerifying ? 'Checking...' : 'Verify'}</span>
          </button>
        </form>

        {/* Error Display */}
        {errorMsg && !scanResult?.record && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
              padding: '0.85rem 1rem',
              borderRadius: '8px',
              background: 'rgba(211, 47, 47, 0.14)',
              border: '1px solid rgba(211, 47, 47, 0.5)',
              color: '#ff8a8a',
              fontSize: '0.86rem',
            }}
          >
            <XCircle size={18} style={{ flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Verification Result Card */}
        {record && (
          <div
            style={{
              borderRadius: '10px',
              padding: '1.15rem',
              background: scanResult.valid ? 'rgba(16, 185, 129, 0.08)' : 'rgba(245, 158, 11, 0.08)',
              border: scanResult.valid
                ? '1.5px solid rgba(16, 185, 129, 0.55)'
                : '1.5px solid rgba(245, 158, 11, 0.55)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.85rem',
            }}
          >
            {/* Status Banner */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                  fontFamily: 'var(--font-heading)',
                  fontSize: '0.82rem',
                  fontWeight: 800,
                  letterSpacing: '0.1em',
                  color: scanResult.valid ? '#34d399' : '#fbbf24',
                }}
              >
                {scanResult.valid ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
                {scanResult.valid ? 'PASS VERIFIED • ENTRY ALLOWED' : 'PAYMENT PENDING / UNVERIFIED'}
              </span>

              <span
                style={{
                  fontFamily: 'monospace',
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  color: '#f4eacc',
                  background: 'rgba(0,0,0,0.45)',
                  padding: '0.25rem 0.6rem',
                  borderRadius: '4px',
                }}
              >
                {record.uniqueId}
              </span>
            </div>

            {isCheckedIn && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                  padding: '0.4rem 0.75rem',
                  borderRadius: '6px',
                  background: 'rgba(16, 185, 129, 0.16)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  color: '#34d399',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                }}
              >
                <Sparkles size={14} /> Checked In at Desk
              </div>
            )}

            {/* Details Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '0.65rem',
                fontSize: '0.86rem',
                color: 'rgba(244, 234, 204, 0.9)',
              }}
            >
              <div>
                <div style={{ fontSize: '0.68rem', color: '#d4af37', textTransform: 'uppercase' }}>Team / Participant</div>
                <strong>{record.teamName || record.participantName}</strong>
              </div>
              <div>
                <div style={{ fontSize: '0.68rem', color: '#d4af37', textTransform: 'uppercase' }}>Leader &amp; Phone</div>
                <span>{record.participantName} • {record.phone}</span>
              </div>
              <div>
                <div style={{ fontSize: '0.68rem', color: '#d4af37', textTransform: 'uppercase' }}>Theme</div>
                <span>{record.theme || 'General'}</span>
              </div>
              <div>
                <div style={{ fontSize: '0.68rem', color: '#d4af37', textTransform: 'uppercase' }}>Accommodation / Fee</div>
                <span>{record.accommodation} • ₹{record.amount}</span>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <div style={{ fontSize: '0.68rem', color: '#d4af37', textTransform: 'uppercase' }}>College</div>
                <span>{record.college}</span>
              </div>
            </div>

            {/* Team Members */}
            {Array.isArray(record.teamMembers) && record.teamMembers.length > 0 && (
              <div style={{ borderTop: '1px solid rgba(244, 234, 204, 0.12)', paddingTop: '0.65rem' }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.72rem', color: '#d4af37', textTransform: 'uppercase', marginBottom: '0.35rem' }}>
                  <Users size={13} /> Squad Members ({record.teamMembers.length + 1} Total)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                  {record.teamMembers.map((m, i) => (
                    <span
                      key={i}
                      style={{
                        fontSize: '0.76rem',
                        padding: '0.25rem 0.6rem',
                        borderRadius: '4px',
                        background: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(244, 234, 204, 0.14)',
                        color: '#f4eacc',
                      }}
                    >
                      {m.name} {m.phone ? `(${m.phone})` : ''}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
              {scanResult.valid && !isCheckedIn && (
                <button
                  type="button"
                  onClick={() =>
                    verifyPassPayload(
                      {
                        order_id: record.orderId,
                        payment_id: record.paymentId,
                        unique_id: record.uniqueId,
                      },
                      'mark_checkin'
                    )
                  }
                  disabled={isVerifying}
                  style={{
                    flex: '1 1 180px',
                    padding: '0.75rem 1rem',
                    borderRadius: '6px',
                    background: '#10b981',
                    border: 'none',
                    color: '#050505',
                    fontFamily: 'var(--font-heading)',
                    fontSize: '0.8rem',
                    fontWeight: 800,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                  }}
                >
                  Mark Team Checked In
                </button>
              )}

              <button
                type="button"
                onClick={startCamera}
                style={{
                  flex: '1 1 150px',
                  padding: '0.75rem 1rem',
                  borderRadius: '6px',
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(244, 234, 204, 0.25)',
                  color: '#f4eacc',
                  fontFamily: 'var(--font-heading)',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.45rem',
                }}
              >
                <RefreshCw size={14} /> Scan Next Pass
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Verified & Checked-In Registrations List */}
      <div
        style={{
          marginTop: '1.5rem',
          background: 'linear-gradient(160deg, rgba(16, 12, 14, 0.92) 0%, rgba(8, 8, 8, 0.97) 100%)',
          border: '1px solid rgba(244, 234, 204, 0.16)',
          borderRadius: '12px',
          padding: '1.2rem',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.6rem',
            flexWrap: 'wrap',
            marginBottom: '0.9rem',
            paddingBottom: '0.7rem',
            borderBottom: '1px solid rgba(244, 234, 204, 0.1)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <CheckCircle2 size={17} color="#34d399" />
            <h2
              style={{
                margin: 0,
                fontFamily: 'var(--font-heading)',
                fontSize: '0.92rem',
                fontWeight: 800,
                letterSpacing: '0.08em',
                color: 'var(--color-star-white)',
                textTransform: 'uppercase',
              }}
            >
              Verified Registrations ({verifiedHistory.length})
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={fetchCheckedInList}
              disabled={isSyncingList}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(244, 234, 204, 0.2)',
                borderRadius: '4px',
                color: 'rgba(244, 234, 204, 0.85)',
                fontSize: '0.68rem',
                padding: '0.25rem 0.55rem',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={11} style={{ animation: isSyncingList ? 'spin 1s linear infinite' : 'none' }} />
              <span>{isSyncingList ? 'Syncing' : 'Sync'}</span>
            </button>

            {verifiedHistory.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowClearPrompt((prev) => !prev);
                  setClearError('');
                  setClearPinInput('');
                }}
                style={{
                  background: showClearPrompt ? 'rgba(211, 47, 47, 0.16)' : 'transparent',
                  border: showClearPrompt
                    ? '1px solid rgba(211, 47, 47, 0.55)'
                    : '1px solid rgba(244, 234, 204, 0.2)',
                  borderRadius: '4px',
                  color: showClearPrompt ? '#ff8a8a' : 'rgba(244, 234, 204, 0.65)',
                  fontSize: '0.68rem',
                  padding: '0.25rem 0.55rem',
                  cursor: 'pointer',
                }}
              >
                {showClearPrompt ? 'Cancel' : 'Clear List'}
              </button>
            )}
          </div>
        </div>

        {showClearPrompt && (
          <form
            onSubmit={handleClearListConfirm}
            style={{
              marginBottom: '0.85rem',
              padding: '0.75rem 0.9rem',
              borderRadius: '8px',
              background: 'rgba(211, 47, 47, 0.1)',
              border: '1px solid rgba(211, 47, 47, 0.45)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.55rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.76rem', color: '#f4eacc', fontWeight: 700 }}>
              <Lock size={13} color="#d32f2f" />
              <span>Enter Organizer Passkey to clear all checked-in records:</span>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input
                type="password"
                value={clearPinInput}
                onChange={(e) => setClearPinInput(e.target.value)}
                placeholder="Enter passkey"
                autoFocus
                style={{
                  flex: '1 1 160px',
                  padding: '0.5rem 0.7rem',
                  borderRadius: '4px',
                  background: 'rgba(0, 0, 0, 0.45)',
                  border: '1px solid rgba(244, 234, 204, 0.22)',
                  color: '#f4eacc',
                  fontSize: '0.84rem',
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                disabled={isClearingList}
                style={{
                  padding: '0.5rem 0.9rem',
                  borderRadius: '4px',
                  background: '#d32f2f',
                  border: 'none',
                  color: '#ffffff',
                  fontFamily: 'var(--font-heading)',
                  fontSize: '0.72rem',
                  fontWeight: 800,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                }}
              >
                {isClearingList ? 'Clearing...' : 'Confirm Clear'}
              </button>
            </div>
            {clearError && <div style={{ fontSize: '0.74rem', color: '#ff8a8a' }}>{clearError}</div>}
          </form>
        )}

        {dbSyncWarning && (
          <div
            style={{
              marginBottom: '0.75rem',
              padding: '0.6rem 0.8rem',
              borderRadius: '6px',
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.45)',
              color: '#fbbf24',
              fontSize: '0.76rem',
              lineHeight: 1.45,
            }}
          >
            {dbSyncWarning}
          </div>
        )}

        {verifiedHistory.length === 0 ? (
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'rgba(244, 234, 204, 0.58)', textAlign: 'center', padding: '0.6rem 0' }}>
            No passes scanned yet. Verified teams will appear here automatically after scanning.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {verifiedHistory.map((item) => {
              const checked = Boolean(item.checkedInAt || checkedInLocalMap[item.uniqueId]);
              return (
                <div
                  key={item.uniqueId}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                    padding: '0.75rem 0.9rem',
                    borderRadius: '8px',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: checked
                      ? '1px solid rgba(16, 185, 129, 0.45)'
                      : '1px solid rgba(244, 234, 204, 0.12)',
                  }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '0.2rem' }}>
                      <strong style={{ color: 'var(--color-star-white)', fontSize: '0.9rem' }}>
                        {item.teamName || item.participantName}
                      </strong>
                      <span
                        style={{
                          fontFamily: 'monospace',
                          fontSize: '0.72rem',
                          color: '#d4af37',
                          background: 'rgba(212, 175, 55, 0.1)',
                          padding: '0.12rem 0.4rem',
                          borderRadius: '3px',
                        }}
                      >
                        {item.uniqueId}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.76rem', color: 'rgba(244, 234, 204, 0.7)' }}>
                      Lead: {item.participantName} {item.phone ? `• ${item.phone}` : ''} • {item.theme || 'Hackathon'}
                    </div>
                  </div>

                  <span
                    style={{
                      fontFamily: 'var(--font-heading)',
                      fontSize: '0.66rem',
                      fontWeight: 800,
                      letterSpacing: '0.08em',
                      padding: '0.28rem 0.6rem',
                      borderRadius: '4px',
                      textTransform: 'uppercase',
                      background: checked ? 'rgba(16, 185, 129, 0.18)' : 'rgba(211, 47, 47, 0.14)',
                      border: checked ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(211, 47, 47, 0.4)',
                      color: checked ? '#34d399' : '#f4eacc',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {checked ? '✓ Checked In' : 'Verified'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
        </>
      )}

      {/* Back Link */}
      <div style={{ textAlign: 'center', marginTop: '1.5rem' }}>
        <Link
          to="/"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.4rem',
            color: 'rgba(244, 234, 204, 0.72)',
            textDecoration: 'none',
            fontSize: '0.84rem',
          }}
        >
          <Home size={14} /> Back to SPECTRUM 1.0 Home
        </Link>
      </div>
    </main>
  );
};

export default CheckInPage;
