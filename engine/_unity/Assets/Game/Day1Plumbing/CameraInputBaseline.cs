// PR-11 (NGS-6): Day-1 rebindable Input System + orbit/pan/zoom camera rig baseline.
using System;
using UnityEngine;
using UnityEngine.InputSystem;

namespace Studio.Game.Day1Plumbing
{
    public sealed class StudioCameraRig : MonoBehaviour
    {
        public Vector3 Pivot = Vector3.zero;
        public float Distance = 18f;
        public float MinDistance = 4f;
        public float MaxDistance = 120f;
        public float YawDegrees = 35f;
        public float PitchDegrees = 40f;
        public float MinPitch = 12f;
        public float MaxPitch = 82f;
        public float PanSpeed = 12f;
        public float OrbitSpeed = 0.25f;
        public float ZoomSpeed = 0.02f;

        InputActionAsset actionAsset;
        InputAction panAction;
        InputAction orbitAction;
        InputAction orbitHoldAction;
        InputAction zoomAction;

        void Awake()
        {
            BuildDefaultBindings();
            ApplyTransform();
        }

        void OnEnable() => actionAsset?.Enable();

        void OnDisable() => actionAsset?.Disable();

        void OnDestroy()
        {
            if (actionAsset != null)
            {
                actionAsset.Disable();
                Destroy(actionAsset);
                actionAsset = null;
            }
        }

        public void BuildDefaultBindings()
        {
            if (actionAsset != null) Destroy(actionAsset);
            actionAsset = ScriptableObject.CreateInstance<InputActionAsset>();
            var map = new InputActionMap("Camera");

            panAction = map.AddAction("Pan", InputActionType.Value);
            panAction.AddCompositeBinding("2DVector")
                .With("Up", "<Keyboard>/w")
                .With("Down", "<Keyboard>/s")
                .With("Left", "<Keyboard>/a")
                .With("Right", "<Keyboard>/d");

            orbitAction = map.AddAction("Orbit", InputActionType.Value, "<Pointer>/delta");
            orbitHoldAction = map.AddAction("OrbitHold", InputActionType.Button, "<Mouse>/rightButton");
            zoomAction = map.AddAction("Zoom", InputActionType.Value, "<Mouse>/scroll/y");

            actionAsset.AddActionMap(map);
            actionAsset.Enable();
        }

        public bool RebindAction(string actionName, string newBindingPath, int bindingIndex = 0)
        {
            if (actionAsset == null || string.IsNullOrEmpty(actionName) || string.IsNullOrEmpty(newBindingPath))
                return false;
            var action = actionAsset.FindAction(actionName, false);
            if (action == null || bindingIndex < 0 || bindingIndex >= action.bindings.Count)
                return false;
            action.ApplyBindingOverride(bindingIndex, newBindingPath);
            return true;
        }

        public string ExportBindingOverridesJson() => actionAsset != null ? actionAsset.SaveBindingOverridesAsJson() : "{}";

        public void ImportBindingOverridesJson(string json)
        {
            if (actionAsset != null && !string.IsNullOrEmpty(json))
                actionAsset.LoadBindingOverridesFromJson(json);
        }

        void LateUpdate()
        {
            if (panAction == null) return;
            float dt = Time.unscaledDeltaTime;

            Vector2 pan = panAction.ReadValue<Vector2>();
            if (pan.sqrMagnitude > 0.0001f)
            {
                Quaternion yawRot = Quaternion.Euler(0f, YawDegrees, 0f);
                Vector3 step = StudioDimension.Value == "2d" ? new Vector3(pan.x, pan.y, 0f) : yawRot * new Vector3(pan.x, 0f, pan.y);
                Vector3 move = step * (PanSpeed * dt);
                Pivot += move;
            }

            if (orbitHoldAction != null && orbitHoldAction.IsPressed())
            {
                Vector2 delta = orbitAction.ReadValue<Vector2>();
                YawDegrees += delta.x * OrbitSpeed;
                PitchDegrees = Mathf.Clamp(PitchDegrees - delta.y * OrbitSpeed, MinPitch, MaxPitch);
            }

            float scroll = zoomAction != null ? zoomAction.ReadValue<float>() : 0f;
            if (Mathf.Abs(scroll) > 0.001f)
            {
                Distance = Mathf.Clamp(Distance - scroll * ZoomSpeed * Distance, MinDistance, MaxDistance);
            }

            ApplyTransform();
        }

        public void ApplyTransform()
        {
            if (StudioDimension.Value == "2d")
            {
                transform.SetPositionAndRotation(new Vector3(Pivot.x, Pivot.y, -10f), Quaternion.identity);
                return;
            }
            if (StudioDimension.Value == "2.5d") { YawDegrees = 45f; PitchDegrees = 30f; }
            Quaternion rot = Quaternion.Euler(PitchDegrees, YawDegrees, 0f);
            transform.position = Pivot + rot * new Vector3(0f, 0f, -Distance);
            transform.LookAt(Pivot);
        }
    }
}
