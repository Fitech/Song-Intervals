import React, { useRef, useMemo } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { AudioFrame } from '../hooks/useAudioAnalyzer';

interface RoadSceneProps {
    intensity: number;
    dominantColor: [number, number, number] | null;
    rpm?: number;
    sampleAudioFrame?: () => AudioFrame;
}

const ROAD_WIDTH = 5;
const START_Z = -50;
const END_Z = 10;
const TRACK_LENGTH = END_Z - START_Z;
const NUM_BAR_PAIRS = 12;
const BAR_SPACING = TRACK_LENGTH / NUM_BAR_PAIRS;

// Animated Grid Floor with faint white lines moving TOWARD camera
function GridFloor({ intensity }: { intensity: number }) {
    const materialRef = useRef<THREE.ShaderMaterial>(null);

    const shaderData = useMemo(() => ({
        uniforms: {
            uTime: { value: 0 },
        },
        vertexShader: `
      varying vec2 vUv;
      varying float vZ;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vZ = worldPos.z;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
        fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying float vZ;
      
      void main() {
        vec2 uv = vUv;
        uv.y = fract(uv.y * 100.0 + uTime);
        uv.x = fract(uv.x * 40.0);
        
        float lineX = smoothstep(0.015, 0.0, abs(uv.x - 0.5));
        float lineY = smoothstep(0.015, 0.0, abs(uv.y - 0.5));
        float grid = max(lineX, lineY);
        
        // Fade out with distance
        float fade = 1.0 - smoothstep(0.0, 0.6, vUv.y);
        
        // Faint white color
        vec3 color = vec3(1.0, 1.0, 1.0) * grid * fade * 0.5;
        gl_FragColor = vec4(color, grid * fade * 0.5);
      }
    `,
    }), []);

    useFrame((_, delta) => {
        if (materialRef.current) {
            const safeDelta = Math.min(delta, 0.1);
            // Base speed matches bar speed (15 units/sec)
            // Scale smoothly with intensity: 1.0x at intensity 1, up to 1.5x at intensity 10
            const speedMultiplier = 1.0 + (intensity / 10) * 0.5;
            const gridSpeed = 15 * speedMultiplier;
            materialRef.current.uniforms.uTime.value += safeDelta * gridSpeed;
        }
    });

    // Position Ground at y=0
    return (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -20]}>
            <planeGeometry args={[80, 80, 1, 1]} />
            <shaderMaterial
                ref={materialRef}
                attach="material"
                args={[shaderData]}
                transparent
                side={THREE.DoubleSide}
            />
        </mesh>
    );
}

// Single moving bar that travels toward the camera and rises from ground
interface MovingBarProps {
    offset: number;
    travelRef: React.MutableRefObject<number>;
    side: 'left' | 'right';
    intensity: number;
}

function MovingBar({ offset, travelRef, side, intensity }: MovingBarProps) {
    const meshRef = useRef<THREE.Mesh>(null);
    // Random phase offset so bars don't all bounce in sync
    const phaseOffset = useRef(Math.random() * Math.PI * 2);
    const timeRef = useRef(0);

    // Color based on intensity
    let color: THREE.Color;
    if (intensity <= 3) {
        color = new THREE.Color(0x3b82f6); // Blue for recovery
    } else if (intensity <= 7) {
        color = new THREE.Color(0xfbbf24); // Yellow/orange for moderate
    } else {
        color = new THREE.Color(0xef4444); // Red for high
    }

    const getEmissiveIntensity = (level: number): number => {
        return 0.8 + (level / 10) * 2;
    };

    const xPos = side === 'left' ? -ROAD_WIDTH : ROAD_WIDTH;

    useFrame((_, delta) => {
        if (meshRef.current) {
            const safeDelta = Math.min(delta, 0.1);

            // Update time for smooth sine-wave bounce animation
            timeRef.current += safeDelta;

            // Compute deterministic Z position from shared travel distance so bars stay evenly spaced
            const currentZ = START_Z + ((offset + travelRef.current) % TRACK_LENGTH);

            // Base height from intensity
            const baseHeight = 1.5 + intensity * 0.8;

            // Smooth bouncing animation based purely on intensity
            const bounceAmplitude = 0.3 + (intensity / 10) * 0.8; // 0.3 to 1.1
            const bounceFrequency = 4 + (intensity / 10) * 4;     // 4Hz to 8Hz
            const bounce = Math.sin(timeRef.current * bounceFrequency + phaseOffset.current) * bounceAmplitude;

            // "Rise from the ground" animation for spawn
            const appearDistance = 30;
            const growthProgress = THREE.MathUtils.clamp(
                (currentZ - START_Z) / appearDistance,
                0,
                1
            );

            // EaseOutQuad for pop-up effect
            const scale = growthProgress * (2 - growthProgress);

            // Combine base height with smooth bounce effect
            const finalHeight = (baseHeight + bounce) * scale;

            meshRef.current.scale.y = Math.max(0.01, finalHeight);
            meshRef.current.position.set(xPos, finalHeight / 2, currentZ);
        }
    });

    return (
        <mesh ref={meshRef} position-x={xPos}>
            <cylinderGeometry args={[0.5, 0.5, 1, 16]} />
            <meshStandardMaterial
                color={color}
                emissive={color}
                emissiveIntensity={getEmissiveIntensity(intensity)}
                toneMapped={false}
            />
        </mesh>
    );
}

// Collection of moving bars on both sides
interface MovingBarsProps {
    intensity: number;
}

function MovingBars({ intensity }: MovingBarsProps) {
    const travelRef = useRef(0);

    const barConfigs = useMemo(() => {
        const configs: { offset: number; side: 'left' | 'right' }[] = [];

        for (let i = 0; i < NUM_BAR_PAIRS; i++) {
            const offset = i * BAR_SPACING;
            configs.push({ offset, side: 'left' });
            configs.push({ offset, side: 'right' });
        }
        return configs;
    }, []);

    // Base speed 15 units/sec, scales smoothly with intensity: 1.0x to 1.5x
    const speedMultiplier = 1.0 + (intensity / 10) * 0.5;
    const speed = 15 * speedMultiplier;

    useFrame((_, delta) => {
        const safeDelta = Math.min(delta, 0.1);
        travelRef.current = (travelRef.current + safeDelta * speed) % TRACK_LENGTH;
    });

    return (
        <>
            {barConfigs.map((config, i) => (
                <MovingBar
                    key={i}
                    offset={config.offset}
                    travelRef={travelRef}
                    side={config.side}
                    intensity={intensity}
                />
            ))}
        </>
    );
}

// Recovery zone particle field - gentle floating particles at low intensity
function RecoveryParticles({ intensity }: { intensity: number }) {
    const pointsRef = useRef<THREE.Points>(null);
    const particleCount = 150;

    const particleTexture = useMemo(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext('2d')!;

        const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
        gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
        gradient.addColorStop(0.5, 'rgba(255, 255, 255, 0.5)');
        gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');

        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, 32, 32);

        return new THREE.CanvasTexture(canvas);
    }, []);

    const particleGeometry = useMemo(() => {
        const geometry = new THREE.BufferGeometry();
        const positions = new Float32Array(particleCount * 3);

        for (let i = 0; i < particleCount; i++) {
            const i3 = i * 3;
            positions[i3] = (Math.random() - 0.5) * 40;
            positions[i3 + 1] = Math.random() * 15;
            positions[i3 + 2] = (Math.random() - 0.5) * 60;
        }

        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        return geometry;
    }, []);

    const velocities = useMemo(() => {
        const vels = [];
        for (let i = 0; i < particleCount; i++) {
            vels.push({
                x: (Math.random() - 0.5) * 0.2,
                y: (Math.random() - 0.5) * 0.1,
                z: (Math.random() - 0.5) * 0.2,
            });
        }
        return vels;
    }, []);

    useFrame((_, delta) => {
        if (pointsRef.current) {
            const safeDelta = Math.min(delta, 0.1);
            const positions = pointsRef.current.geometry.attributes.position.array as Float32Array;

            for (let i = 0; i < particleCount; i++) {
                const i3 = i * 3;

                positions[i3] += velocities[i].x * safeDelta * 2;
                positions[i3 + 1] += velocities[i].y * safeDelta * 2;
                positions[i3 + 2] += velocities[i].z * safeDelta * 2;

                if (positions[i3] > 20) positions[i3] = -20;
                if (positions[i3] < -20) positions[i3] = 20;
                if (positions[i3 + 1] > 15) positions[i3 + 1] = 0;
                if (positions[i3 + 1] < 0) positions[i3 + 1] = 15;
                if (positions[i3 + 2] > 30) positions[i3 + 2] = -30;
                if (positions[i3 + 2] < -30) positions[i3 + 2] = 30;
            }

            pointsRef.current.geometry.attributes.position.needsUpdate = true;
        }
    });

    const opacity = intensity <= 3
        ? THREE.MathUtils.mapLinear(intensity, 1, 3, 0.6, 0)
        : 0;

    if (opacity <= 0) return null;

    return (
        <points ref={pointsRef} geometry={particleGeometry}>
            <pointsMaterial
                size={0.2}
                color="#4dd0e1"
                map={particleTexture}
                transparent
                opacity={opacity}
                sizeAttenuation
                blending={THREE.AdditiveBlending}
                depthWrite={false}
            />
        </points>
    );
}

// Main Scene component
function Scene({ intensity, dominantColor }: { intensity: number; dominantColor: [number, number, number] | null }) {
    const fogColor = dominantColor
        ? `rgb(${Math.floor(dominantColor[0] * 0.6)}, ${Math.floor(dominantColor[1] * 0.6)}, ${Math.floor(dominantColor[2] * 0.6)})`
        : '#050510';

    return (
        <>
            <ambientLight intensity={0.2} />
            <pointLight position={[0, 10, 0]} intensity={0.5} />
            <pointLight position={[0, 2, 5]} intensity={0.5} color="#ffffff" />

            <fog attach="fog" args={[fogColor, 10, 50]} />

            <GridFloor intensity={intensity} />

            <RecoveryParticles intensity={intensity} />

            <MovingBars intensity={intensity} />
        </>
    );
}

// Exported component with Canvas
export const RoadScene: React.FC<RoadSceneProps> = ({ intensity, dominantColor }) => {
    return (
        <div className="absolute inset-0 z-0">
            <Canvas
                camera={{
                    position: [0, 3, 10],
                    rotation: [0.05, 0, 0],
                    fov: 75,
                    near: 0.1,
                    far: 100
                }}
                style={{ background: '#050510' }}
            >
                <Scene intensity={intensity} dominantColor={dominantColor} />
            </Canvas>

            {/* Color tint overlay - radial glow from center using album art color */}
            {dominantColor && (
                <div
                    className="absolute inset-0 pointer-events-none z-5"
                    style={{
                        background: `radial-gradient(circle at center, 
                            rgba(${dominantColor[0]}, ${dominantColor[1]}, ${dominantColor[2]}, 0.3) 0%, 
                            rgba(${dominantColor[0]}, ${dominantColor[1]}, ${dominantColor[2]}, 0.15) 40%, 
                            transparent 70%)`
                    }}
                />
            )}

            {/* Intensity number overlay */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                <span
                    className="text-white font-bold text-9xl drop-shadow-lg"
                    style={{
                        textShadow: intensity <= 3
                            ? '0 0 40px rgba(34, 211, 238, 0.8)'
                            : intensity <= 7
                                ? '0 0 40px rgba(245, 158, 11, 0.8)'
                                : '0 0 40px rgba(239, 68, 68, 0.8)'
                    }}
                >
                    {intensity > 0 ? intensity : ''}
                </span>
            </div>
        </div>
    );
};

export default RoadScene;
