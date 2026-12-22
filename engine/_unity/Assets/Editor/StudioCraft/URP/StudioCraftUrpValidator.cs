// URP 17.x pipeline, SSAO (ScriptableRendererFeature via SerializedObject), and Volume validator adapter (PR-08).
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

[InitializeOnLoad]
public static class StudioCraftUrpValidator
{
    static StudioCraftUrpValidator()
    {
        StudioCraftValidator.PipelineInspector = InspectPipeline;
        StudioCraftValidator.ScenePipelineInspector = InspectScene;
    }

    static void InspectPipeline(StudioCraftValidator.Report rep)
    {
        var urp = GraphicsSettings.defaultRenderPipeline as UniversalRenderPipelineAsset;
        if (urp == null)
        {
            rep.AssignedPipeline = "none";
            rep.Problems.Add("urp: GraphicsSettings.defaultRenderPipeline is not a UniversalRenderPipelineAsset");
            return;
        }
        rep.AssignedPipeline = "URP:" + urp.name;
        if (!urp.supportsHDR) rep.Problems.Add("urp: supportsHDR must be true");
        if (urp.renderScale < 0.85f || urp.renderScale > 1.0f) rep.Problems.Add($"urp: renderScale {urp.renderScale:0.00} outside [0.85, 1.0]");
        if (StudioCraftValidator.Is2D) { Inspect2DRenderer(rep, urp); return; }
        if (urp.shadowCascadeCount < 2) rep.Problems.Add($"urp: shadowCascadeCount {urp.shadowCascadeCount} < 2");
        if (urp.shadowDistance < 60f) rep.Problems.Add($"urp: shadowDistance {urp.shadowDistance:0.0} < 60");
        if (urp.mainLightShadowmapResolution < 2048) rep.Problems.Add($"urp: mainLightShadowmapResolution {urp.mainLightShadowmapResolution} < 2048");
        if (!urp.supportsSoftShadows) rep.Problems.Add("urp: supportsSoftShadows must be true");
        if (urp.shadowCascadeCount >= 4 && urp.cascade4Split.x > 0.08f)
            rep.Warnings.Add($"urp: near cascade4Split.x={urp.cascade4Split.x:0.00} > 0.08 (tighten for contact shadowing)");

        // URP SSAO is a ScriptableRendererFeature with private m_Settings: inspect via SerializedObject.
        bool foundSsao = false;
        var urpSo = new SerializedObject(urp);
        var rdList = urpSo.FindProperty("m_RendererDataList");
        if (rdList != null)
        {
            for (int i = 0; i < rdList.arraySize; i++)
            {
                var rd = rdList.GetArrayElementAtIndex(i).objectReferenceValue as ScriptableRendererData;
                if (rd == null) continue;
                foreach (var feat in rd.rendererFeatures)
                {
                    if (feat is ScreenSpaceAmbientOcclusion ssao && ssao.isActive)
                    {
                        foundSsao = true;
                        var so = new SerializedObject(ssao);
                        var pInt = so.FindProperty("m_Settings.Intensity");
                        var pRad = so.FindProperty("m_Settings.Radius");
                        var pDir = so.FindProperty("m_Settings.DirectLightingStrength");
                        var pSrc = so.FindProperty("m_Settings.Source");
                        float intensity = pInt != null ? pInt.floatValue : -1f;
                        float radius = pRad != null ? pRad.floatValue : -1f;
                        float direct = pDir != null ? pDir.floatValue : -1f;
                        int source = pSrc != null ? pSrc.intValue : -1;
                        rep.Notes.Add($"urpSSAO(int={intensity:0.00},rad={radius:0.00},dir={direct:0.00},src={source})");
                        if (intensity < 0.30f || intensity > 1.20f)
                            rep.Problems.Add($"urp-ssao: Intensity {intensity:0.00} outside [0.30, 1.20]");
                        if (radius < 0.15f || radius > 1.0f)
                            rep.Problems.Add($"urp-ssao: Radius {radius:0.00} outside [0.15, 1.00]");
                        if (direct < 0f || direct > 0.35f)
                            rep.Problems.Add($"urp-ssao: DirectLightingStrength {direct:0.00} outside [0.00, 0.35]");
                    }
                }
            }
        }
        if (!foundSsao) rep.Problems.Add("urp: active ScreenSpaceAmbientOcclusion renderer feature missing on UniversalRendererData");
    }

    // A 2D or 2.5D game draws with the 2D renderer; the shadow and SSAO rules above belong to the 3D one.
    static void Inspect2DRenderer(StudioCraftValidator.Report rep, UniversalRenderPipelineAsset urp)
    {
        var list = new SerializedObject(urp).FindProperty("m_RendererDataList");
        var first = list != null && list.arraySize > 0 ? list.GetArrayElementAtIndex(0).objectReferenceValue : null;
        string type = first != null ? first.GetType().Name : "none";
        rep.Notes.Add("renderer=" + type);
        if (type != "Renderer2DData")
            rep.Problems.Add($"urp: a {StudioCraftValidator.Dimension} game needs a 2D Renderer Data asset first in the renderer list, found {type}");
    }

    static void InspectScene(StudioCraftValidator.Report rep, string scenePath)
    {
        if (StudioCraftValidator.Is2D) return;
        if (RenderSettings.skybox == null) rep.Problems.Add($"{scenePath}: RenderSettings.skybox is null");
        if (RenderSettings.ambientMode == AmbientMode.Flat) rep.Problems.Add($"{scenePath}: RenderSettings.ambientMode must not be Flat");
        if (RenderSettings.defaultReflectionMode != DefaultReflectionMode.Skybox)
            rep.Problems.Add($"{scenePath}: defaultReflectionMode must be Skybox");

        var vols = Object.FindObjectsByType<Volume>(FindObjectsSortMode.None);
        Volume globalVol = null;
        foreach (var v in vols) if (v.isActiveAndEnabled && v.isGlobal && v.sharedProfile != null) { globalVol = v; break; }
        if (globalVol == null)
        {
            rep.Problems.Add($"{scenePath}: missing active global Volume with sharedProfile");
        }
        else
        {
            var prof = globalVol.sharedProfile;
            if (!prof.TryGet<Tonemapping>(out var tm) || !tm.active || !tm.mode.overrideState || tm.mode.value != TonemappingMode.ACES)
                rep.Problems.Add($"{scenePath}: global Volume must enable Tonemapping ACES");
            if (!prof.TryGet<ColorAdjustments>(out var ca) || !ca.active || ca.postExposure.value < -0.5f || ca.postExposure.value > 0.5f)
                rep.Problems.Add($"{scenePath}: global Volume ColorAdjustments.postExposure must be active in [-0.5, 0.5]");
            if (prof.TryGet<Bloom>(out var bl) && bl.active)
            {
                if (bl.intensity.value > 0.65f) rep.Problems.Add($"{scenePath}: Bloom intensity {bl.intensity.value:0.00} > 0.65");
                else if (bl.intensity.value > 0.45f || bl.threshold.value < 0.9f)
                    rep.Warnings.Add($"{scenePath}: Bloom restraint warning (threshold={bl.threshold.value:0.00}, intensity={bl.intensity.value:0.00})");
            }
            rep.Notes.Add($"urpVol(tm={(tm != null ? tm.mode.value.ToString() : "none")},postExp={(ca != null ? ca.postExposure.value.ToString("0.00") : "none")})");
        }

        var cam = Camera.main;
        if (cam != null)
        {
            if (!cam.allowHDR)
                rep.Problems.Add($"{scenePath}: Main Camera must have allowHDR=true");
            var data = cam.GetComponent<UniversalAdditionalCameraData>();
            if (data == null || !data.renderPostProcessing)
                rep.Problems.Add($"{scenePath}: Main Camera requires UniversalAdditionalCameraData with renderPostProcessing=true");
            var urp = GraphicsSettings.defaultRenderPipeline as UniversalRenderPipelineAsset;
            if (urp != null && urp.msaaSampleCount < 2 && (data == null || data.antialiasing == AntialiasingMode.None))
                rep.Problems.Add($"{scenePath}: camera needs AA (MSAA >= 2 or camera antialiasing != None)");
        }
    }
}
