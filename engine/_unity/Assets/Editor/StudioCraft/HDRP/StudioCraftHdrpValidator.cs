// HDRP 17.6.0 pipeline, ScreenSpaceAmbientOcclusion, ContactShadows, and Exposure validator adapter (PR-08).
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.HighDefinition;

[InitializeOnLoad]
public static class StudioCraftHdrpValidator
{
    static StudioCraftHdrpValidator()
    {
        StudioCraftValidator.PipelineInspector = InspectPipeline;
        StudioCraftValidator.ScenePipelineInspector = InspectScene;
    }

    static void InspectPipeline(StudioCraftValidator.Report rep)
    {
        var hdrp = GraphicsSettings.defaultRenderPipeline as HDRenderPipelineAsset;
        if (hdrp == null)
        {
            rep.AssignedPipeline = "none";
            rep.Problems.Add("hdrp: GraphicsSettings.defaultRenderPipeline is not an HDRenderPipelineAsset");
            return;
        }
        rep.AssignedPipeline = "HDRP:" + hdrp.name;
        var s = hdrp.currentPlatformRenderPipelineSettings;
        if (!s.supportSSAO) rep.Problems.Add("hdrp: currentPlatformRenderPipelineSettings.supportSSAO must be true");
        if (!s.supportShadowMask) rep.Warnings.Add("hdrp: supportShadowMask is false");
        rep.Notes.Add($"hdrpSettings(ssao={s.supportSSAO},shadowMask={s.supportShadowMask},volumetrics={s.supportVolumetrics})");
    }

    static void InspectScene(StudioCraftValidator.Report rep, string scenePath)
    {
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
                rep.Problems.Add($"{scenePath}: HDRP global Volume must enable Tonemapping ACES");
            if (!prof.TryGet<Exposure>(out var exp) || !exp.active)
                rep.Problems.Add($"{scenePath}: HDRP global Volume must enable Exposure");
            if (!prof.TryGet<ScreenSpaceAmbientOcclusion>(out var ssao) || !ssao.active)
                rep.Problems.Add($"{scenePath}: HDRP global Volume must enable ScreenSpaceAmbientOcclusion");
            else if (ssao.intensity.value < 0.30f || ssao.intensity.value > 1.20f)
                rep.Problems.Add($"{scenePath}: HDRP ScreenSpaceAmbientOcclusion intensity {ssao.intensity.value:0.00} outside [0.30, 1.20]");
            if (!prof.TryGet<ContactShadows>(out var cs) || !cs.active || !cs.enable.value)
                rep.Problems.Add($"{scenePath}: HDRP global Volume must enable ContactShadows");
            if (!prof.TryGet<VisualEnvironment>(out var ve) || !ve.active)
                rep.Problems.Add($"{scenePath}: HDRP global Volume must enable VisualEnvironment sky");
            if (prof.TryGet<Bloom>(out var bl) && bl.active && bl.intensity.value > 0.65f)
                rep.Problems.Add($"{scenePath}: HDRP Bloom intensity {bl.intensity.value:0.00} > 0.65");
            rep.Notes.Add($"hdrpVol(tm={(tm != null ? tm.mode.value.ToString() : "none")},ssao={(ssao != null ? ssao.intensity.value.ToString("0.00") : "none")},cs={(cs != null && cs.enable.value)})");
        }

        var cam = Camera.main;
        if (cam != null)
        {
            var hdCam = cam.GetComponent<HDAdditionalCameraData>();
            if (hdCam == null || hdCam.antialiasing == HDAdditionalCameraData.AntialiasingMode.None)
                rep.Problems.Add($"{scenePath}: HDRP Main Camera must have HDAdditionalCameraData with antialiasing enabled");
            else if (!hdCam.stopNaNs || !hdCam.dithering)
                rep.Warnings.Add($"{scenePath}: HDRP Main Camera recommends stopNaNs=true and dithering=true");
        }
    }
}
