import React, { useState } from 'react';
import { useSpotify } from '../context/SpotifyContext';

export const SpotifyPlayer: React.FC = () => {
    const {
        isConnected,
        isPlaying,
        currentTrack,
        position,
        duration,
        dominantColor,
        playlists,
        isLoadingPlaylists,
        selectedPlaylistUri,
        connect,
        togglePlay,
        nextTrack,
        previousTrack,
        playPlaylist,
        selectAndPlayPlaylist,
        refreshPlaylists
    } = useSpotify();

    const [isPickerOpen, setIsPickerOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [customUriInput, setCustomUriInput] = useState('');

    const formatTime = (ms: number) => {
        const seconds = Math.floor(ms / 1000);
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    const progress = duration > 0 ? (position / duration) * 100 : 0;

    // Create gradient background from dominant color
    const bgStyle = dominantColor
        ? {
            background: `linear-gradient(135deg, 
                rgba(${dominantColor[0]}, ${dominantColor[1]}, ${dominantColor[2]}, 0.5) 40%, 
                rgba(0, 0, 0, 0.5) 100%)`,
            borderColor: `rgba(${dominantColor[0]}, ${dominantColor[1]}, ${dominantColor[2]}, 0.5)`
        }
        : {
            background: 'rgba(0, 0, 0, 0.8)',
            borderColor: 'rgba(255, 255, 255, 0.2)'
        };

    // Handle play - if no track is playing, start the playlist
    const handlePlay = () => {
        if (!currentTrack) {
            playPlaylist();
        } else {
            togglePlay();
        }
    };

    const parsePlaylistInput = (raw: string): string | null => {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        if (trimmed.startsWith('spotify:playlist:')) {
            return trimmed;
        }
        const match = trimmed.match(/open\.spotify\.com\/playlist\/([a-zA-Z0-9]+)/);
        if (match && match[1]) {
            return `spotify:playlist:${match[1]}`;
        }
        if (/^[a-zA-Z0-9]{22}$/.test(trimmed)) {
            return `spotify:playlist:${trimmed}`;
        }
        return null;
    };

    const handleCustomPlaylistSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const uri = parsePlaylistInput(customUriInput);
        if (uri) {
            selectAndPlayPlaylist(uri);
            setCustomUriInput('');
            setIsPickerOpen(false);
        }
    };

    const activePlaylist = playlists.find(p => p.uri === selectedPlaylistUri);
    const activePlaylistLabel = activePlaylist
        ? activePlaylist.name
        : selectedPlaylistUri === 'spotify:playlist:2yCWTfAD9DUUqa4xyCc9SC'
            ? 'Default Intervals Workout'
            : 'Custom Playlist';

    const filteredPlaylists = playlists.filter(p =>
        p.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
    );

    if (!isConnected) {
        return (
            <div className="spotify-player spotify-player--disconnected" style={bgStyle}>
                <button onClick={connect} className="spotify-connect-btn">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                        <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
                    </svg>
                    Connect Spotify
                </button>
            </div>
        );
    }

    return (
        <div className="spotify-player" style={bgStyle}>
            {/* Playlist Picker Popover (opens upward) */}
            {isPickerOpen && (
                <div className="spotify-playlist-popover">
                    <div className="spotify-playlist-popover-header">
                        <span>SELECT PLAYLIST</span>
                        <div className="spotify-playlist-popover-actions">
                            <button
                                type="button"
                                className="spotify-playlist-refresh-btn"
                                onClick={refreshPlaylists}
                                title="Refresh playlists"
                            >
                                ↻
                            </button>
                            <button
                                type="button"
                                className="spotify-playlist-close-btn"
                                onClick={() => setIsPickerOpen(false)}
                            >
                                ×
                            </button>
                        </div>
                    </div>

                    <input
                        type="text"
                        className="spotify-playlist-search"
                        placeholder="Filter your playlists..."
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                    />

                    <div className="spotify-playlist-list">
                        {/* Built-in Default Workout Playlist */}
                        <button
                            type="button"
                            className={`spotify-playlist-item ${selectedPlaylistUri === 'spotify:playlist:2yCWTfAD9DUUqa4xyCc9SC' ? 'active' : ''}`}
                            onClick={() => {
                                selectAndPlayPlaylist('spotify:playlist:2yCWTfAD9DUUqa4xyCc9SC');
                                setIsPickerOpen(false);
                            }}
                        >
                            <div className="spotify-playlist-thumb spotify-playlist-thumb--default">⚡</div>
                            <div className="spotify-playlist-meta">
                                <div className="spotify-playlist-title">Default Intervals Workout</div>
                                <div className="spotify-playlist-sub">Built-in workout playlist</div>
                            </div>
                        </button>

                        {isLoadingPlaylists && (
                            <div className="spotify-playlist-empty">Loading your Spotify playlists...</div>
                        )}

                        {!isLoadingPlaylists && filteredPlaylists.length === 0 && (
                            <div className="spotify-playlist-empty">
                                {playlists.length === 0
                                    ? 'No playlists found on your account.'
                                    : 'No matching playlists.'}
                            </div>
                        )}

                        {filteredPlaylists.map(pl => {
                            const isSelected = pl.uri === selectedPlaylistUri;
                            return (
                                <button
                                    type="button"
                                    key={pl.id}
                                    className={`spotify-playlist-item ${isSelected ? 'active' : ''}`}
                                    onClick={() => {
                                        selectAndPlayPlaylist(pl.uri);
                                        setIsPickerOpen(false);
                                    }}
                                >
                                    {pl.imageUrl ? (
                                        <img
                                            src={pl.imageUrl}
                                            alt={pl.name}
                                            className="spotify-playlist-thumb"
                                        />
                                    ) : (
                                        <div className="spotify-playlist-thumb">♪</div>
                                    )}
                                    <div className="spotify-playlist-meta">
                                        <div className="spotify-playlist-title">{pl.name}</div>
                                        <div className="spotify-playlist-sub">
                                            {pl.trackCount} tracks{pl.ownerName ? ` • ${pl.ownerName}` : ''}
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>

                    <form onSubmit={handleCustomPlaylistSubmit} className="spotify-playlist-custom-form">
                        <input
                            type="text"
                            className="spotify-playlist-custom-input"
                            placeholder="Or paste Spotify playlist link / URI..."
                            value={customUriInput}
                            onChange={e => setCustomUriInput(e.target.value)}
                        />
                        <button type="submit" className="spotify-playlist-custom-btn">
                            Play
                        </button>
                    </form>
                </div>
            )}

            {/* Compact Playlist Selector Bar */}
            <button
                type="button"
                className="spotify-playlist-trigger"
                onClick={() => setIsPickerOpen(prev => !prev)}
                title="Change Spotify playlist"
            >
                <span className="spotify-playlist-trigger-icon">☰</span>
                <span className="spotify-playlist-trigger-text">{activePlaylistLabel}</span>
                <span className="spotify-playlist-trigger-caret">{isPickerOpen ? '▾' : '▴'}</span>
            </button>

            {/* Album Art - on top */}
            <div className="spotify-album-art">
                {currentTrack?.album.images[0] ? (
                    <img
                        src={currentTrack.album.images[0].url}
                        alt={currentTrack.album.name}
                        crossOrigin="anonymous"
                    />
                ) : (
                    <div className="spotify-album-placeholder">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="24" height="24">
                            <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
                        </svg>
                    </div>
                )}
            </div>

            {/* Content Row: Track Info + Controls */}
            <div className="spotify-content-row">
                {/* Track Info - left side */}
                <div className="spotify-track-info">
                    <div className="spotify-track-name">
                        {currentTrack?.name || 'Click play to start'}
                    </div>
                    <div className="spotify-artist-name">
                        {currentTrack?.artists.map(a => a.name).join(', ') || 'Workout playlist ready'}
                    </div>
                </div>

                {/* Controls - right side */}
                <div className="spotify-controls">
                    <button onClick={previousTrack} className="spotify-control-btn">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14">
                            <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                        </svg>
                    </button>
                    <button onClick={handlePlay} className="spotify-control-btn spotify-control-btn--play">
                        {isPlaying ? (
                            <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16">
                                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                            </svg>
                        ) : (
                            <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16">
                                <path d="M8 5v14l11-7z" />
                            </svg>
                        )}
                    </button>
                    <button onClick={nextTrack} className="spotify-control-btn">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14">
                            <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
                        </svg>
                    </button>
                </div>
            </div>

            {/* Progress Bar - full width at bottom */}
            <div className="spotify-progress">
                <span className="spotify-time">{formatTime(position)}</span>
                <div className="spotify-progress-bar">
                    <div
                        className="spotify-progress-fill"
                        style={{
                            width: `${progress}%`,
                            backgroundColor: 'rgba(255, 255, 255, 0.9)'
                        }}
                    />
                </div>
                <span className="spotify-time">{formatTime(duration)}</span>
            </div>
        </div>
    );
};

export default SpotifyPlayer;
