// A sprite on an upright card in a 3D world: it turns to the camera about the vertical axis, writes depth (cards sort by
// depth, not by layer), and casts and receives the main light's shadow. Both shadow toggles are per material.
Shader "Studio/Billboard Card"
{
    Properties
    {
        [MainTexture] _BaseMap ("Sprite", 2D) = "white" {}
        [MainColor] _BaseColor ("Tint", Color) = (1, 1, 1, 1)
        _Cutoff ("Alpha cutoff", Range(0, 1)) = 0.5
        [ToggleUI] _CastShadow ("Cast shadow", Float) = 1
        [ToggleUI] _ReceiveShadow ("Receive shadow", Float) = 1
        [HideInInspector] _ZWrite ("Write depth", Float) = 1
    }
    SubShader
    {
        Tags { "RenderPipeline" = "UniversalPipeline" "RenderType" = "TransparentCutout" "Queue" = "AlphaTest" "DisableBatching" = "True" }
        Cull Off
        ZWrite [_ZWrite]

        HLSLINCLUDE
        #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

        TEXTURE2D(_BaseMap);
        SAMPLER(sampler_BaseMap);
        CBUFFER_START(UnityPerMaterial)
            float4 _BaseMap_ST;
            half4 _BaseColor;
            half _Cutoff;
            half _CastShadow;
            half _ReceiveShadow;
            half _ZWrite;
        CBUFFER_END

        struct Attributes { float4 positionOS : POSITION; float2 uv : TEXCOORD0; };
        struct Varyings { float4 positionCS : SV_POSITION; float2 uv : TEXCOORD0; float3 positionWS : TEXCOORD1; };

        // The camera's forward, not the way to its position: every card stays parallel under an orthographic camera.
        // UNITY_MATRIX_V is the light's in the shadow pass, so there the card faces the camera's place instead.
        float3 CardPositionWS(float3 positionOS, float3 toCamera)
        {
            float3 origin = TransformObjectToWorld(float3(0, 0, 0));
            float2 flatDir = toCamera.xz;
            flatDir = dot(flatDir, flatDir) > 1e-6 ? normalize(flatDir) : float2(0, -1);
            float3 right = float3(-flatDir.y, 0, flatDir.x);
            float width = length(TransformObjectToWorldDir(float3(1, 0, 0), false));
            float height = length(TransformObjectToWorldDir(float3(0, 1, 0), false));
            return origin + right * (positionOS.x * width) + float3(0, positionOS.y * height, 0);
        }

        half4 Sprite(float2 uv)
        {
            half4 c = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, uv) * _BaseColor;
            clip(c.a - _Cutoff);
            return c;
        }

        Varyings CardVertex(Attributes i)
        {
            Varyings o;
            o.positionWS = CardPositionWS(i.positionOS.xyz, UNITY_MATRIX_V[2].xyz);
            o.positionCS = TransformWorldToHClip(o.positionWS);
            o.uv = TRANSFORM_TEX(i.uv, _BaseMap);
            return o;
        }
        ENDHLSL

        Pass
        {
            Name "ForwardLit"
            Tags { "LightMode" = "UniversalForward" }
            HLSLPROGRAM
            #pragma vertex CardVertex
            #pragma fragment Frag
            #pragma multi_compile _ _MAIN_LIGHT_SHADOWS _MAIN_LIGHT_SHADOWS_CASCADE _MAIN_LIGHT_SHADOWS_SCREEN
            #pragma multi_compile_fragment _ _SHADOWS_SOFT
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Lighting.hlsl"

            half4 Frag(Varyings i) : SV_Target
            {
                half4 c = Sprite(i.uv);
                Light light = GetMainLight(TransformWorldToShadowCoord(i.positionWS));
                half shadow = lerp(1.0h, light.shadowAttenuation, _ReceiveShadow);
                half3 ambient = SampleSH(half3(0, 1, 0));
                return half4(c.rgb * (light.color * shadow + ambient), 1);
            }
            ENDHLSL
        }

        Pass
        {
            Name "ShadowCaster"
            Tags { "LightMode" = "ShadowCaster" }
            ZWrite On
            ZTest LEqual
            ColorMask 0
            HLSLPROGRAM
            #pragma vertex ShadowVertex
            #pragma fragment ShadowFrag

            Varyings ShadowVertex(Attributes i)
            {
                Varyings o;
                o.positionWS = CardPositionWS(i.positionOS.xyz, _WorldSpaceCameraPos - TransformObjectToWorld(float3(0, 0, 0)));
                o.positionCS = TransformWorldToHClip(o.positionWS);
                o.uv = TRANSFORM_TEX(i.uv, _BaseMap);
                return o;
            }

            half4 ShadowFrag(Varyings i) : SV_Target
            {
                clip(_CastShadow - 0.5);
                Sprite(i.uv);
                return 0;
            }
            ENDHLSL
        }

        Pass
        {
            Name "DepthOnly"
            Tags { "LightMode" = "DepthOnly" }
            ZWrite On
            ColorMask R
            HLSLPROGRAM
            #pragma vertex CardVertex
            #pragma fragment DepthFrag
            half4 DepthFrag(Varyings i) : SV_Target { Sprite(i.uv); return i.positionCS.z; }
            ENDHLSL
        }
    }
}
