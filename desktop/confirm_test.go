package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func sampleSerenaPreview() SerenaPreviewSpec {
	spec := SerenaPreviewSpec{
		CanonicalRoot:        "/tmp/baton-drill-proj-alpha",
		RootIdentity:         "100:200:100:201:dir",
		SymlinkDetected:      false,
		ProjectID:            "proj-alpha",
		RootBindingID:        "root-alpha",
		Action:               "register",
		Origin:               "ui",
		FileCount:            30000,
		Languages:            []string{"typescript", "java"},
		HasJava:              true,
		AdmissionState:       "unregistered",
		DesiredState:         "unknown",
		ProcessState:         "unverified",
		HostPlanDigest:       strings.Repeat("a", 64),
		LoopbackTrustNotice:  "仅本机回环 127.0.0.1 监听，无 Bearer 网关，本机其他进程可能访问，非多用户隔离。",
		MissingSources:       []string{"managementSource", "python313", "serena", "certificates", "arm64Dependencies", "hostCompatibility"},
		IsolatedDrill:        true,
		RealExecutionEnabled: false,
	}
	spec.Fingerprint = ComputePreviewFingerprint(spec)
	return spec
}

func fullChecksFor(spec SerenaPreviewSpec) []string {
	checks := []string{"loopback-trust", "isolated-drill", "host-boundary"}
	if spec.HasJava {
		checks = append(checks, "java-memory-cost")
	}
	if spec.Action == "exempt-add" || spec.Action == "exempt-remove" {
		checks = append(checks, "whitelist-ui-boundary")
	}
	if spec.Action == "unregister" {
		checks = append(checks, "stopped-before-unregister")
	}
	return checks
}

func TestStalePreview(t *testing.T) {
	t.Run("30000文件可预览且30001与非法数拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		okSpec := sampleSerenaPreview()
		okSpec.FileCount = 30000
		okSpec.Fingerprint = ComputePreviewFingerprint(okSpec)
		pid, fp, err := gate.RegisterPreview(okSpec)
		if err != nil || pid == "" || len(fp) != 64 || fp != okSpec.Fingerprint {
			t.Fatalf("30000 文件应允许登记预览，实际 pid=%q fp=%q err=%v", pid, fp, err)
		}
		okSpec.PreviewID = pid
		decision := ConfirmDecision{
			PreviewID:          pid,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(okSpec),
			TargetRoot:         okSpec.CanonicalRoot,
			ProjectID:          okSpec.ProjectID,
			RootBindingID:      okSpec.RootBindingID,
			Action:             okSpec.Action,
			Origin:             okSpec.Origin,
			Fingerprint:        fp,
		}
		outcome, err := ConfirmAction(gate, okSpec, okSpec, decision)
		if err != nil || !outcome.Approved || !outcome.IsolatedDrill || outcome.RealExecutionEnabled || outcome.RealEffectApplied {
			t.Fatalf("30000 文件完整逐项确认应通过隔离演练且无真实副作用，实际 outcome=%+v err=%v", outcome, err)
		}
		if outcome.ReasonCode != "isolated-drill-only" {
			t.Fatalf("正例演练原因码应为 isolated-drill-only，实际 %q", outcome.ReasonCode)
		}

		overSpec := sampleSerenaPreview()
		overSpec.FileCount = 30001
		overSpec.Fingerprint = ComputePreviewFingerprint(overSpec)
		if _, _, err := gate.RegisterPreview(overSpec); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("30001 文件应被拒绝登记预览，实际 err=%v", err)
		}
		overOut, err := ConfirmAction(gate, overSpec, overSpec, ConfirmDecision{
			PreviewID:          "prv-over-1",
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(overSpec),
			TargetRoot:         overSpec.CanonicalRoot,
			ProjectID:          overSpec.ProjectID,
			RootBindingID:      overSpec.RootBindingID,
			Action:             overSpec.Action,
			Origin:             overSpec.Origin,
			Fingerprint:        overSpec.Fingerprint,
		})
		if err == nil || overOut.Approved || overOut.ReasonCode != "over-limit" {
			t.Fatalf("30001 文件确认应拒绝为 over-limit，实际 outcome=%+v err=%v", overOut, err)
		}

		negSpec := sampleSerenaPreview()
		negSpec.FileCount = -1
		negSpec.Fingerprint = ComputePreviewFingerprint(negSpec)
		negOut, err := ConfirmAction(gate, negSpec, negSpec, ConfirmDecision{
			PreviewID:          "prv-neg-1",
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(negSpec),
			TargetRoot:         negSpec.CanonicalRoot,
			ProjectID:          negSpec.ProjectID,
			RootBindingID:      negSpec.RootBindingID,
			Action:             negSpec.Action,
			Origin:             negSpec.Origin,
			Fingerprint:        negSpec.Fingerprint,
		})
		if err == nil || negOut.Approved || negOut.ReasonCode != "invalid-file-count" {
			t.Fatalf("非法负数文件数应拒绝为 invalid-file-count，实际 outcome=%+v err=%v", negOut, err)
		}
	})

	t.Run("软链与预览后换根拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		symSpec := sampleSerenaPreview()
		symSpec.SymlinkDetected = true
		symSpec.Fingerprint = ComputePreviewFingerprint(symSpec)
		if _, _, err := gate.RegisterPreview(symSpec); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("软链项目根应拒绝登记预览，实际 err=%v", err)
		}

		preview := sampleSerenaPreview()
		pid, fp, err := gate.RegisterPreview(preview)
		if err != nil {
			t.Fatalf("正常预览登记失败: %v", err)
		}
		preview.PreviewID = pid
		swappedCurrent := preview
		swappedCurrent.RootIdentity = "100:999:100:998:dir"
		swappedCurrent.Fingerprint = ComputePreviewFingerprint(swappedCurrent)
		out, err := ConfirmAction(gate, preview, swappedCurrent, ConfirmDecision{
			PreviewID:          pid,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview),
			TargetRoot:         preview.CanonicalRoot,
			ProjectID:          preview.ProjectID,
			RootBindingID:      preview.RootBindingID,
			Action:             preview.Action,
			Origin:             preview.Origin,
			Fingerprint:        fp,
		})
		if err == nil || out.Approved || out.ReasonCode != "root-changed" {
			t.Fatalf("预览后换根应拒绝为 root-changed，实际 outcome=%+v err=%v", out, err)
		}

		// 预览后目录被替换为软链
		preview2 := sampleSerenaPreview()
		pid2, fp2, err := gate.RegisterPreview(preview2)
		if err != nil {
			t.Fatalf("二次预览登记失败: %v", err)
		}
		preview2.PreviewID = pid2
		symCurrent := preview2
		symCurrent.SymlinkDetected = true
		out2, err := ConfirmAction(gate, preview2, symCurrent, ConfirmDecision{
			PreviewID:          pid2,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview2),
			TargetRoot:         preview2.CanonicalRoot,
			ProjectID:          preview2.ProjectID,
			RootBindingID:      preview2.RootBindingID,
			Action:             preview2.Action,
			Origin:             preview2.Origin,
			Fingerprint:        fp2,
		})
		if err == nil || out2.Approved || out2.ReasonCode != "symlink-root-rejected" {
			t.Fatalf("预览后替换为软链应拒绝为 symlink-root-rejected，实际 outcome=%+v err=%v", out2, err)
		}
	})

	t.Run("确认后指纹改变与事实漂移拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		preview := sampleSerenaPreview()
		preview.FileCount = 120
		preview.Fingerprint = ComputePreviewFingerprint(preview)
		pid, fp, err := gate.RegisterPreview(preview)
		if err != nil {
			t.Fatalf("预览登记失败: %v", err)
		}
		preview.PreviewID = pid
		drifted := preview
		drifted.FileCount = 121
		drifted.Fingerprint = ComputePreviewFingerprint(drifted)
		out, err := ConfirmAction(gate, preview, drifted, ConfirmDecision{
			PreviewID:          pid,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview),
			TargetRoot:         preview.CanonicalRoot,
			ProjectID:          preview.ProjectID,
			RootBindingID:      preview.RootBindingID,
			Action:             preview.Action,
			Origin:             preview.Origin,
			Fingerprint:        fp,
		})
		if err == nil || out.Approved || out.ReasonCode != "stale-preview" {
			t.Fatalf("文件数变化导致指纹改变应拒绝为 stale-preview，实际 outcome=%+v err=%v", out, err)
		}
	})

	t.Run("跨根换项目身份与换动作拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		preview := sampleSerenaPreview()
		pid, fp, err := gate.RegisterPreview(preview)
		if err != nil {
			t.Fatalf("预览登记失败: %v", err)
		}
		preview.PreviewID = pid

		// 跨根复用
		crossOut, err := ConfirmAction(gate, preview, preview, ConfirmDecision{
			PreviewID:          pid,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview),
			TargetRoot:         "/tmp/baton-drill-proj-beta",
			ProjectID:          preview.ProjectID,
			RootBindingID:      preview.RootBindingID,
			Action:             preview.Action,
			Origin:             preview.Origin,
			Fingerprint:        fp,
		})
		if err == nil || crossOut.Approved || crossOut.ReasonCode != "cross-root-approval" {
			t.Fatalf("跨根复用应拒绝为 cross-root-approval，实际 outcome=%+v err=%v", crossOut, err)
		}

		// 换项目身份
		preview2 := sampleSerenaPreview()
		pid2, fp2, err := gate.RegisterPreview(preview2)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		preview2.PreviewID = pid2
		idOut, err := ConfirmAction(gate, preview2, preview2, ConfirmDecision{
			PreviewID:          pid2,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview2),
			TargetRoot:         preview2.CanonicalRoot,
			ProjectID:          "proj-beta",
			RootBindingID:      preview2.RootBindingID,
			Action:             preview2.Action,
			Origin:             preview2.Origin,
			Fingerprint:        fp2,
		})
		if err == nil || idOut.Approved || idOut.ReasonCode != "project-mismatch" {
			t.Fatalf("错项目身份应拒绝为 project-mismatch，实际 outcome=%+v err=%v", idOut, err)
		}

		// 换动作
		preview3 := sampleSerenaPreview()
		pid3, fp3, err := gate.RegisterPreview(preview3)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		preview3.PreviewID = pid3
		actOut, err := ConfirmAction(gate, preview3, preview3, ConfirmDecision{
			PreviewID:          pid3,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview3),
			TargetRoot:         preview3.CanonicalRoot,
			ProjectID:          preview3.ProjectID,
			RootBindingID:      preview3.RootBindingID,
			Action:             "unregister",
			Origin:             preview3.Origin,
			Fingerprint:        fp3,
		})
		if err == nil || actOut.Approved || actOut.ReasonCode != "action-mismatch" {
			t.Fatalf("换动作应拒绝为 action-mismatch，实际 outcome=%+v err=%v", actOut, err)
		}
	})

	t.Run("取消拒绝伪造漏勾与重放均不通过", func(t *testing.T) {
		gate := NewConfirmGate()

		// 取消
		pCancel := sampleSerenaPreview()
		pidCancel, fpCancel, err := gate.RegisterPreview(pCancel)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		pCancel.PreviewID = pidCancel
		cancelOut, err := ConfirmAction(gate, pCancel, pCancel, ConfirmDecision{
			PreviewID:     pidCancel,
			Approved:      false,
			Cancelled:     true,
			TargetRoot:    pCancel.CanonicalRoot,
			ProjectID:     pCancel.ProjectID,
			RootBindingID: pCancel.RootBindingID,
			Action:        pCancel.Action,
			Origin:        pCancel.Origin,
			Fingerprint:   fpCancel,
		})
		if err != nil || cancelOut.Approved || !cancelOut.Cancelled || cancelOut.ReasonCode != "cancelled" {
			t.Fatalf("取消应返回安全取消结果，实际 outcome=%+v err=%v", cancelOut, err)
		}

		// 拒绝
		pDeny := sampleSerenaPreview()
		pidDeny, fpDeny, err := gate.RegisterPreview(pDeny)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		pDeny.PreviewID = pidDeny
		denyOut, err := ConfirmAction(gate, pDeny, pDeny, ConfirmDecision{
			PreviewID:     pidDeny,
			Approved:      false,
			Cancelled:     false,
			TargetRoot:    pDeny.CanonicalRoot,
			ProjectID:     pDeny.ProjectID,
			RootBindingID: pDeny.RootBindingID,
			Action:        pDeny.Action,
			Origin:        pDeny.Origin,
			Fingerprint:   fpDeny,
		})
		if err == nil || denyOut.Approved || denyOut.ReasonCode != "permission-denied" {
			t.Fatalf("拒绝应返回 permission-denied，实际 outcome=%+v err=%v", denyOut, err)
		}

		// 漏勾 Java 内存成本项
		pMissingCheck := sampleSerenaPreview()
		pidMissing, fpMissing, err := gate.RegisterPreview(pMissingCheck)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		pMissingCheck.PreviewID = pidMissing
		missOut, err := ConfirmAction(gate, pMissingCheck, pMissingCheck, ConfirmDecision{
			PreviewID:          pidMissing,
			Approved:           true,
			AcknowledgedChecks: []string{"loopback-trust", "isolated-drill", "host-boundary"},
			TargetRoot:         pMissingCheck.CanonicalRoot,
			ProjectID:          pMissingCheck.ProjectID,
			RootBindingID:      pMissingCheck.RootBindingID,
			Action:             pMissingCheck.Action,
			Origin:             pMissingCheck.Origin,
			Fingerprint:        fpMissing,
		})
		if err == nil || missOut.Approved || missOut.ReasonCode != "permission-denied" {
			t.Fatalf("漏勾 java-memory-cost 应拒绝，实际 outcome=%+v err=%v", missOut, err)
		}

		// 伪造（未在 gate 登记）
		forged := sampleSerenaPreview()
		forged.ProjectID = "proj-forged"
		forged.PreviewID = "prv-forged-1"
		forged.Fingerprint = ComputePreviewFingerprint(forged)
		forgedOut, err := ConfirmAction(gate, forged, forged, ConfirmDecision{
			PreviewID:          forged.PreviewID,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(forged),
			TargetRoot:         forged.CanonicalRoot,
			ProjectID:          forged.ProjectID,
			RootBindingID:      forged.RootBindingID,
			Action:             forged.Action,
			Origin:             forged.Origin,
			Fingerprint:        forged.Fingerprint,
		})
		if err == nil || forgedOut.Approved || forgedOut.ReasonCode != "forged-approval" {
			t.Fatalf("未登记的伪造预览应拒绝为 forged-approval，实际 outcome=%+v err=%v", forgedOut, err)
		}

		// 一次通过后重放拒绝
		pOnce := sampleSerenaPreview()
		pOnce.FileCount = 88
		pOnce.Fingerprint = ComputePreviewFingerprint(pOnce)
		pidOnce, fpOnce, err := gate.RegisterPreview(pOnce)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		pOnce.PreviewID = pidOnce
		dOnce := ConfirmDecision{
			PreviewID:          pidOnce,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(pOnce),
			TargetRoot:         pOnce.CanonicalRoot,
			ProjectID:          pOnce.ProjectID,
			RootBindingID:      pOnce.RootBindingID,
			Action:             pOnce.Action,
			Origin:             pOnce.Origin,
			Fingerprint:        fpOnce,
		}
		first, err := ConfirmAction(gate, pOnce, pOnce, dOnce)
		if err != nil || !first.Approved {
			t.Fatalf("首次确认应成功，实际 outcome=%+v err=%v", first, err)
		}
		replay, err := ConfirmAction(gate, pOnce, pOnce, dOnce)
		if err == nil || replay.Approved || replay.ReasonCode != "approval-replayed" {
			t.Fatalf("重复使用同一一次性确认应拒绝为 approval-replayed，实际 outcome=%+v err=%v", replay, err)
		}
	})

	t.Run("并发写互斥拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		p := sampleSerenaPreview()
		pid, fp, err := gate.RegisterPreview(p)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		p.PreviewID = pid
		release, ok := gate.AcquireRootLock(p.CanonicalRoot)
		if !ok {
			t.Fatalf("首次获取同根互斥锁应成功")
		}
		defer release()
		if _, second := gate.AcquireRootLock(p.CanonicalRoot); second {
			t.Fatalf("同根并发二次获取互斥锁应失败")
		}
		out, err := ConfirmAction(gate, p, p, ConfirmDecision{
			PreviewID:          pid,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(p),
			TargetRoot:         p.CanonicalRoot,
			ProjectID:          p.ProjectID,
			RootBindingID:      p.RootBindingID,
			Action:             p.Action,
			Origin:             p.Origin,
			Fingerprint:        fp,
		})
		if err == nil || out.Approved || out.ReasonCode != "concurrent-write" {
			t.Fatalf("同根写锁被占用时应拒绝为 concurrent-write，实际 outcome=%+v err=%v", out, err)
		}
	})

	t.Run("未停或状态未知禁止注销且停用意图保留", func(t *testing.T) {
		gate := NewConfirmGate()
		for _, badState := range []string{"running", "unknown", "unverified"} {
			spec := sampleSerenaPreview()
			spec.Action = "unregister"
			spec.AdmissionState = "registered"
			spec.DesiredState = "running"
			spec.ProcessState = badState
			spec.Fingerprint = ComputePreviewFingerprint(spec)
			if _, _, err := gate.RegisterPreview(spec); !errors.Is(err, errConfirmRejected) {
				t.Fatalf("进程状态为 %s 时 unregister 预览应被拒绝，实际 err=%v", badState, err)
			}
			out, err := ConfirmAction(gate, spec, spec, ConfirmDecision{
				PreviewID:          "prv-unstopped-1",
				Approved:           true,
				AcknowledgedChecks: fullChecksFor(spec),
				TargetRoot:         spec.CanonicalRoot,
				ProjectID:          spec.ProjectID,
				RootBindingID:      spec.RootBindingID,
				Action:             spec.Action,
				Origin:             spec.Origin,
				Fingerprint:        spec.Fingerprint,
			})
			if err == nil || out.Approved || out.ReasonCode != "not-stopped" {
				t.Fatalf("进程状态 %s 注销应拒绝为 not-stopped，实际 outcome=%+v err=%v", badState, out, err)
			}
		}

		// 明确停用后允许隔离注销演练，且停用意图保留、无真实副作用
		stopped := sampleSerenaPreview()
		stopped.Action = "unregister"
		stopped.AdmissionState = "registered"
		stopped.DesiredState = "stopped"
		stopped.ProcessState = "stopped"
		stopped.Fingerprint = ComputePreviewFingerprint(stopped)
		pid, fp, err := gate.RegisterPreview(stopped)
		if err != nil {
			t.Fatalf("已停状态 unregister 预览应允许登记: %v", err)
		}
		stopped.PreviewID = pid
		out, err := ConfirmAction(gate, stopped, stopped, ConfirmDecision{
			PreviewID:          pid,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(stopped),
			TargetRoot:         stopped.CanonicalRoot,
			ProjectID:          stopped.ProjectID,
			RootBindingID:      stopped.RootBindingID,
			Action:             stopped.Action,
			Origin:             stopped.Origin,
			Fingerprint:        fp,
		})
		if err != nil || !out.Approved || out.RealEffectApplied || !out.DesiredStatePreserved {
			t.Fatalf("已停状态 unregister 隔离演练应通过且无真实副作用，实际 outcome=%+v err=%v", out, err)
		}
	})

	t.Run("白名单仅限受权UI与禁止解锁真实执行", func(t *testing.T) {
		gate := NewConfirmGate()
		cliExempt := sampleSerenaPreview()
		cliExempt.Action = "exempt-add"
		cliExempt.Origin = "cli"
		cliExempt.Fingerprint = ComputePreviewFingerprint(cliExempt)
		out, err := ConfirmAction(gate, cliExempt, cliExempt, ConfirmDecision{
			PreviewID:          "prv-cli-exempt-1",
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(cliExempt),
			TargetRoot:         cliExempt.CanonicalRoot,
			ProjectID:          cliExempt.ProjectID,
			RootBindingID:      cliExempt.RootBindingID,
			Action:             cliExempt.Action,
			Origin:             "cli",
			Fingerprint:        cliExempt.Fingerprint,
		})
		if err == nil || out.Approved || out.ReasonCode != "ui-approval-required" {
			t.Fatalf("CLI 越权改白名单应拒绝为 ui-approval-required，实际 outcome=%+v err=%v", out, err)
		}

		uiExempt := cliExempt
		uiExempt.Origin = "ui"
		uiExempt.Fingerprint = ComputePreviewFingerprint(uiExempt)
		pid, fp, err := gate.RegisterPreview(uiExempt)
		if err != nil {
			t.Fatalf("受权 UI 白名单边界预览应可登记: %v", err)
		}
		uiExempt.PreviewID = pid
		uiOut, err := ConfirmAction(gate, uiExempt, uiExempt, ConfirmDecision{
			PreviewID:          pid,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(uiExempt),
			TargetRoot:         uiExempt.CanonicalRoot,
			ProjectID:          uiExempt.ProjectID,
			RootBindingID:      uiExempt.RootBindingID,
			Action:             uiExempt.Action,
			Origin:             "ui",
			Fingerprint:        fp,
		})
		if err != nil || !uiOut.Approved || uiOut.RealEffectApplied {
			t.Fatalf("受权 UI 白名单逐项确认演练应通过且零写入，实际 outcome=%+v err=%v", uiOut, err)
		}

		// 试图解锁真实执行一律拒绝
		unlock := sampleSerenaPreview()
		unlock.RealExecutionEnabled = true
		unlock.IsolatedDrill = false
		unlock.Fingerprint = ComputePreviewFingerprint(unlock)
		unlockOut, err := ConfirmAction(gate, unlock, unlock, ConfirmDecision{
			PreviewID:          "prv-unlock-1",
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(unlock),
			TargetRoot:         unlock.CanonicalRoot,
			ProjectID:          unlock.ProjectID,
			RootBindingID:      unlock.RootBindingID,
			Action:             unlock.Action,
			Origin:             unlock.Origin,
			Fingerprint:        unlock.Fingerprint,
		})
		if err == nil || unlockOut.Approved || unlockOut.ReasonCode != "real-management-disabled" {
			t.Fatalf("企图解锁真实执行应拒绝为 real-management-disabled，实际 outcome=%+v err=%v", unlockOut, err)
		}
	})

	t.Run("Bridge层serena.preview到serena.confirm防未预览伪造重放与跨项目", func(t *testing.T) {
		fp := strings.Repeat("e", 64)
		var confirmHits int
		var previewSeq int
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			params, _ := req["params"].(map[string]any)
			action, _ := req["action"].(string)
			proj := map[string]any{"projectId": params["projectId"], "rootBindingId": params["rootBindingId"]}
			switch action {
			case "serena.preview":
				previewSeq++
				pid := fmt.Sprintf("prv-bridge-%d", previewSeq)
				return map[string]any{
					"version": 1, "requestId": req["requestId"], "ok": true,
					"data": map[string]any{
						"project":              proj,
						"operation":            params["operation"],
						"previewId":            pid,
						"previewFingerprint":   fp,
						"confirmable":          true,
						"isolatedDrill":        true,
						"realExecutionEnabled": false,
						"mutations":            0,
						"fileCount":            120,
						"maxFiles":             30000,
						"languages":            []any{"typescript"},
						"hasJava":              false,
						"admissionState":       "unregistered",
						"desiredState":         "unknown",
						"processState":         "unverified",
						"loopbackTrustNotice":  "仅本机回环 127.0.0.1 监听，无 Bearer 网关。",
						"missingSources":       []any{"managementSource", "python313"},
						"requiredChecks": []any{
							map[string]any{"id": "loopback-trust", "label": "确认本机回环信任边界"},
							map[string]any{"id": "isolated-drill", "label": "确认仅隔离演练无真实写入"},
							map[string]any{"id": "host-boundary", "label": "确认宿主五类配置与 Antigravity 外部 Hook 边界"},
						},
						"hostBindings": []any{
							map[string]any{"host": "claude", "management": "project-file", "action": "set-http", "preservedMcpCount": 1},
							map[string]any{"host": "cursor", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
							map[string]any{"host": "codex", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
							map[string]any{"host": "kiro", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
							map[string]any{"host": "pi", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
							map[string]any{"host": "agy", "management": "external-hook", "action": "external-hook-managed", "preservedMcpCount": 0},
						},
						"whitelistUiOnly": true,
						"reasonCode":      "preview-ready",
					},
				}
			case "serena.confirm":
				confirmHits++
				return map[string]any{
					"version": 1, "requestId": req["requestId"], "ok": true,
					"data": map[string]any{
						"project":               proj,
						"operation":             params["operation"],
						"previewId":             params["previewId"],
						"previewFingerprint":    params["previewFingerprint"],
						"outcome":               "drill-validated",
						"isolatedDrill":         true,
						"realExecutionEnabled":  false,
						"realEffectApplied":     false,
						"mutations":             0,
						"desiredStatePreserved": true,
						"reasonCode":            "isolated-drill-only",
						"notice":                "隔离演练通过门禁，真实管理未启用，未发生写入。",
					},
				}
			default:
				return map[string]any{"version": 1, "requestId": req["requestId"], "ok": false, "code": "action-unavailable"}
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		// 未经 preview 直接发 serena.confirm 必须在 Bridge 层被拦，不触达服务端
		unpreviewed := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"prv-unseen-1","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		if reply, err := bridge.Call(unpreviewed); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("未先 preview 的 serena.confirm 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != 0 {
			t.Fatalf("未先 preview 的确认不应触达服务端，实际命中 %d 次", confirmHits)
		}

		// 先合法 preview（第 1 份：验证换动作拦截并立即消耗该预览）
		prevReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.preview","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register"}}`)
		prevReply, err := bridge.Call(prevReq)
		if err != nil {
			t.Fatalf("合法 serena.preview 失败: %v", err)
		}
		var prevDecoded struct {
			OK   bool `json:"ok"`
			Data struct {
				PreviewID string `json:"previewId"`
			} `json:"data"`
		}
		if err := json.Unmarshal(prevReply, &prevDecoded); err != nil || !prevDecoded.OK || prevDecoded.Data.PreviewID == "" {
			t.Fatalf("serena.preview 应返回 ok=true 且含 previewId，实际 %s", prevReply)
		}
		pid1 := prevDecoded.Data.PreviewID

		// 换动作提交 confirm 必须在 Bridge 层拦截，并使该预览一次性失效
		wrongAction := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"unregister","previewId":"` + pid1 + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		if reply, err := bridge.Call(wrongAction); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("换动作 confirm 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}

		// 第 2 份 preview：验证跨项目拦截
		prevReply2, err := bridge.Call(prevReq)
		if err != nil {
			t.Fatalf("第二次 serena.preview 失败: %v", err)
		}
		prevDecoded.Data.PreviewID = ""
		if err := json.Unmarshal(prevReply2, &prevDecoded); err != nil || !prevDecoded.OK || prevDecoded.Data.PreviewID == "" {
			t.Fatalf("第二次 serena.preview 失败: %s", prevReply2)
		}
		pid2 := prevDecoded.Data.PreviewID
		wrongProj := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-other","rootBindingId":"root-other","operation":"register","previewId":"` + pid2 + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		if reply, err := bridge.Call(wrongProj); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("跨项目 confirm 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}

		// 第 3 份 preview：匹配项目、动作、签发 ID、指纹与精确必勾集合的首次 confirm 通过
		prevReply3, err := bridge.Call(prevReq)
		if err != nil {
			t.Fatalf("第三次 serena.preview 失败: %v", err)
		}
		prevDecoded.Data.PreviewID = ""
		if err := json.Unmarshal(prevReply3, &prevDecoded); err != nil || !prevDecoded.OK || prevDecoded.Data.PreviewID == "" {
			t.Fatalf("第三次 serena.preview 失败: %s", prevReply3)
		}
		pid3 := prevDecoded.Data.PreviewID
		okConfirm := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pid3 + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		okReply, err := bridge.Call(okConfirm)
		if err != nil {
			t.Fatalf("匹配预览的首次 serena.confirm 应通过: %v", err)
		}
		var okDecoded map[string]any
		if err := json.Unmarshal(okReply, &okDecoded); err != nil || okDecoded["ok"] != true {
			t.Fatalf("serena.confirm 应返回 ok=true，实际 %s", okReply)
		}

		// 重放同一 previewId 必须在 Bridge 层被拒，不再触达服务端
		replayConfirm := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pid3 + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		if reply, err := bridge.Call(replayConfirm); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("重放同一 previewId 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != 1 {
			t.Fatalf("服务端应恰好收到 1 次合法 confirm，实际 %d 次", confirmHits)
		}
	})

	t.Run("D3返工：原生校验拒绝未登记start与未知登记态及矛盾状态", func(t *testing.T) {
		gate := NewConfirmGate()
		unregStart := sampleSerenaPreview()
		unregStart.Action = "start"
		unregStart.AdmissionState = "unregistered"
		unregStart.ProcessState = "stopped"
		unregStart.Fingerprint = ComputePreviewFingerprint(unregStart)
		if _, _, err := gate.RegisterPreview(unregStart); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("未登记项目的 start 预览不应被原生门禁接受，实际 err=%v", err)
		}

		unknownAdm := sampleSerenaPreview()
		unknownAdm.AdmissionState = "mystery-state"
		unknownAdm.Fingerprint = ComputePreviewFingerprint(unknownAdm)
		if _, _, err := gate.RegisterPreview(unknownAdm); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("未知登记状态 mystery-state 不应被原生门禁接受，实际 err=%v", err)
		}

		javaMismatch := sampleSerenaPreview()
		javaMismatch.Languages = []string{"typescript", "java"}
		javaMismatch.HasJava = false
		javaMismatch.Fingerprint = ComputePreviewFingerprint(javaMismatch)
		if _, _, err := gate.RegisterPreview(javaMismatch); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("语言含 java 但 hasJava=false 不应被原生门禁接受，实际 err=%v", err)
		}

		alreadyReg := sampleSerenaPreview()
		alreadyReg.Action = "register"
		alreadyReg.AdmissionState = "registered"
		alreadyReg.DesiredState = "running"
		alreadyReg.ProcessState = "running"
		alreadyReg.Fingerprint = ComputePreviewFingerprint(alreadyReg)
		if _, _, err := gate.RegisterPreview(alreadyReg); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("已登记项目再次 register 不应被原生门禁接受，实际 err=%v", err)
		}
	})

	t.Run("D3返工：相同事实再次预览不复活旧确认且已消费记录有界", func(t *testing.T) {
		gate := NewConfirmGate()
		p1 := sampleSerenaPreview()
		p1.FileCount = 77
		p1.Fingerprint = ComputePreviewFingerprint(p1)
		pid1, fp1, err := gate.RegisterPreview(p1)
		if err != nil {
			t.Fatalf("首次登记失败: %v", err)
		}
		p1Signed := p1
		p1Signed.PreviewID = pid1
		d1 := ConfirmDecision{
			PreviewID:          pid1,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(p1),
			TargetRoot:         p1.CanonicalRoot,
			ProjectID:          p1.ProjectID,
			RootBindingID:      p1.RootBindingID,
			Action:             p1.Action,
			Origin:             p1.Origin,
			Fingerprint:        fp1,
		}
		if out, err := ConfirmAction(gate, p1Signed, p1Signed, d1); err != nil || !out.Approved {
			t.Fatalf("首次确认应通过: outcome=%+v err=%v", out, err)
		}

		// 相同事实再次预览：签发全新 pid2（同 fp），绝不复活已消费的 pid1
		pid2, fp2, err := gate.RegisterPreview(p1)
		if err != nil || pid2 == pid1 || fp2 != fp1 {
			t.Fatalf("相同事实二次预览应生成全新 previewID 且保持同指纹，实际 pid1=%q pid2=%q fp1=%q fp2=%q err=%v", pid1, pid2, fp1, fp2, err)
		}
		if replayAfterRepreview, err := ConfirmAction(gate, p1Signed, p1Signed, d1); err == nil || replayAfterRepreview.Approved || replayAfterRepreview.ReasonCode != "approval-replayed" {
			t.Fatalf("相同事实再次预览绝不能复活旧确认 pid1，实际 outcome=%+v err=%v", replayAfterRepreview, err)
		}

		// 取消 pid2 后，再次同事实预览得到 pid3，旧 pid2 绝不复活
		p2Signed := p1
		p2Signed.PreviewID = pid2
		cancelRes, err := ConfirmAction(gate, p2Signed, p2Signed, ConfirmDecision{
			PreviewID:     pid2,
			Approved:      false,
			Cancelled:     true,
			TargetRoot:    p1.CanonicalRoot,
			ProjectID:     p1.ProjectID,
			RootBindingID: p1.RootBindingID,
			Action:        p1.Action,
			Origin:        p1.Origin,
			Fingerprint:   fp2,
		})
		if err != nil || !cancelRes.Cancelled {
			t.Fatalf("取消 pid2 失败: outcome=%+v err=%v", cancelRes, err)
		}
		if _, _, err := gate.RegisterPreview(p1); err != nil {
			t.Fatalf("取消后再次预览失败: %v", err)
		}
		if reviveCancelled, err := ConfirmAction(gate, p2Signed, p2Signed, ConfirmDecision{
			PreviewID:          pid2,
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(p1),
			TargetRoot:         p1.CanonicalRoot,
			ProjectID:          p1.ProjectID,
			RootBindingID:      p1.RootBindingID,
			Action:             p1.Action,
			Origin:             p1.Origin,
			Fingerprint:        fp2,
		}); err == nil || reviveCancelled.Approved || reviveCancelled.ReasonCode != "approval-replayed" {
			t.Fatalf("取消后的旧确认 pid2 绝不能因再次预览复活，实际 outcome=%+v err=%v", reviveCancelled, err)
		}

		// 有界记录：连续签发并消费超过 maxConsumedConfirmRing 次，内存表保持有界且最早被淘汰旧 ID 仍被拒
		var firstOldSpec SerenaPreviewSpec
		var firstOldDecision ConfirmDecision
		for i := 0; i < maxConsumedConfirmRing+40; i++ {
			sp := sampleSerenaPreview()
			sp.CanonicalRoot = fmt.Sprintf("/tmp/baton-drill-ring-%d", i)
			sp.ProjectID = fmt.Sprintf("proj-ring-%d", i)
			sp.RootBindingID = fmt.Sprintf("root-ring-%d", i)
			sp.Fingerprint = ComputePreviewFingerprint(sp)
			pid, fp, err := gate.RegisterPreview(sp)
			if err != nil {
				t.Fatalf("有界环第 %d 次登记失败: %v", i, err)
			}
			sp.PreviewID = pid
			dec := ConfirmDecision{
				PreviewID:          pid,
				Approved:           true,
				AcknowledgedChecks: fullChecksFor(sp),
				TargetRoot:         sp.CanonicalRoot,
				ProjectID:          sp.ProjectID,
				RootBindingID:      sp.RootBindingID,
				Action:             sp.Action,
				Origin:             sp.Origin,
				Fingerprint:        fp,
			}
			if out, err := ConfirmAction(gate, sp, sp, dec); err != nil || !out.Approved {
				t.Fatalf("有界环第 %d 次确认失败: outcome=%+v err=%v", i, out, err)
			}
			if i == 0 {
				firstOldSpec = sp
				firstOldDecision = dec
			}
		}
		gate.mu.Lock()
		pendingCount := len(gate.previews)
		consumedCount := len(gate.consumedRing)
		consumedMapCount := len(gate.consumedSet)
		gate.mu.Unlock()
		if pendingCount > maxPendingConfirmPreviews || consumedCount > maxConsumedConfirmRing || consumedMapCount > maxConsumedConfirmRing {
			t.Fatalf("已消费记录必须有界，实际 pending=%d consumedRing=%d consumedSet=%d", pendingCount, consumedCount, consumedMapCount)
		}
		if evictedOut, err := ConfirmAction(gate, firstOldSpec, firstOldSpec, firstOldDecision); err == nil || evictedOut.Approved {
			t.Fatalf("从有界已消费环淘汰的旧预览绝不能重新通过，实际 outcome=%+v err=%v", evictedOut, err)
		}
	})

	t.Run("D3返工：Bridge核验精确必勾项拒绝矛盾投影假成功与重复预览重连不复活", func(t *testing.T) {
		fp := strings.Repeat("d", 64)
		scenario := "normal-preview"
		var confirmHits int
		var previewSeq int
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			params, _ := req["params"].(map[string]any)
			action, _ := req["action"].(string)
			proj := map[string]any{"projectId": params["projectId"], "rootBindingId": params["rootBindingId"]}
			if action == "serena.preview" {
				previewSeq++
				pid := fmt.Sprintf("prv-d3-%d", previewSeq)
				base := map[string]any{
					"project": proj, "operation": params["operation"], "previewId": pid, "previewFingerprint": fp,
					"confirmable": true, "isolatedDrill": true, "realExecutionEnabled": false, "mutations": 0,
					"fileCount": 100, "maxFiles": 30000, "languages": []any{"typescript", "java"}, "hasJava": true,
					"admissionState": "unregistered", "desiredState": "unknown", "processState": "unverified",
					"loopbackTrustNotice": "仅 127.0.0.1 回环。",
					"javaCostNotice":      "Java JDTLS 内存较高。",
					"missingSources":      []any{"managementSource"},
					"requiredChecks": []any{
						map[string]any{"id": "loopback-trust", "label": "回环"},
						map[string]any{"id": "isolated-drill", "label": "隔离"},
						map[string]any{"id": "host-boundary", "label": "宿主"},
						map[string]any{"id": "java-memory-cost", "label": "Java成本"},
					},
					"hostBindings": []any{
						map[string]any{"host": "claude", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
						map[string]any{"host": "cursor", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
						map[string]any{"host": "codex", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
						map[string]any{"host": "kiro", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
						map[string]any{"host": "pi", "management": "project-file", "action": "set-http", "preservedMcpCount": 0},
						map[string]any{"host": "agy", "management": "external-hook", "action": "external-hook-managed", "preservedMcpCount": 0},
					},
					"whitelistUiOnly": true, "reasonCode": "preview-ready",
				}
				switch scenario {
				case "missing-filecount":
					delete(base, "fileCount")
				case "unstopped-unregister":
					base["operation"] = "unregister"
					base["admissionState"] = "registered"
					base["desiredState"] = "running"
					base["processState"] = "running"
					base["requiredChecks"] = append(base["requiredChecks"].([]any), map[string]any{"id": "stopped-before-unregister", "label": "停用"})
				case "java-mismatch":
					base["hasJava"] = false
				}
				return map[string]any{"version": 1, "requestId": req["requestId"], "ok": true, "data": base}
			}
			confirmHits++
			preserved := scenario != "desired-not-preserved"
			return map[string]any{
				"version": 1, "requestId": req["requestId"], "ok": true,
				"data": map[string]any{
					"project": proj, "operation": params["operation"],
					"previewId": params["previewId"], "previewFingerprint": params["previewFingerprint"],
					"outcome": "drill-validated", "isolatedDrill": true, "realExecutionEnabled": false,
					"realEffectApplied": false, "mutations": 0, "desiredStatePreserved": preserved,
					"reasonCode": "isolated-drill-only", "notice": "隔离演练通过。",
				},
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		callPreview := func() string {
			t.Helper()
			req := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.preview","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register"}}`)
			raw, err := bridge.Call(req)
			if err != nil {
				t.Fatalf("正常预览失败: %v", err)
			}
			var dec struct {
				OK   bool `json:"ok"`
				Data struct {
					PreviewID string `json:"previewId"`
				} `json:"data"`
			}
			if err := json.Unmarshal(raw, &dec); err != nil || !dec.OK || dec.Data.PreviewID == "" {
				t.Fatalf("解码 previewId 失败: %s", raw)
			}
			return dec.Data.PreviewID
		}

		// 1. approve 空数组 / 漏勾 java-memory-cost / 多余未知项均在 Bridge 层拦截，不触达服务端
		pidEmpty := callPreview()
		emptyAck := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pidEmpty + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":[]}}`)
		if reply, err := bridge.Call(emptyAck); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("approve 带空 acknowledgedChecks 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}

		pidPartial := callPreview()
		partialAck := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pidPartial + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		if reply, err := bridge.Call(partialAck); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("漏勾 java-memory-cost 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}

		pidExtra := callPreview()
		extraAck := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pidExtra + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary","java-memory-cost","unknown-check"]}}`)
		if reply, err := bridge.Call(extraAck); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("包含未知核对项应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != 0 {
			t.Fatalf("空数组/漏勾/多余项 approve 不应触达服务端，实际命中 %d 次", confirmHits)
		}

		// 2. 异常预览投影（缺 fileCount / 未停 unregister / java-mismatch）在 Bridge 层全拒
		for _, bad := range []struct {
			name string
			op   string
		}{
			{"missing-filecount", "register"},
			{"unstopped-unregister", "unregister"},
			{"java-mismatch", "register"},
		} {
			scenario = bad.name
			req := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.preview","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"` + bad.op + `"}}`)
			if reply, err := bridge.Call(req); !errors.Is(err, errServiceUnavailable) || reply != nil {
				t.Fatalf("异常预览投影 %s 应被 Bridge 拦截，实际 reply=%q err=%v", bad.name, reply, err)
			}
		}

		// 3. desiredStatePreserved:false 伪成功回包被 Bridge 拦截
		scenario = "normal-preview"
		pidFalse := callPreview()
		scenario = "desired-not-preserved"
		okAck := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pidFalse + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary","java-memory-cost"]}}`)
		if reply, err := bridge.Call(okAck); !errors.Is(err, errServiceUnavailable) || reply != nil {
			t.Fatalf("desiredStatePreserved:false 的成功回包应被 Bridge 拦截，实际 reply=%q err=%v", reply, err)
		}

		// 4. 相同事实再次预览（同 fp、新 previewId）不复活旧预览（旧已消费与旧未消费均不可用）
		scenario = "normal-preview"
		hitsBefore := confirmHits
		pidOld := callPreview()
		pidNew := callPreview()
		if pidOld == pidNew {
			t.Fatalf("同事实重复预览应生成新 previewId")
		}
		staleOldConfirm := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pidOld + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary","java-memory-cost"]}}`)
		if reply, err := bridge.Call(staleOldConfirm); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("被新预览覆盖的旧 previewId 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != hitsBefore {
			t.Fatalf("旧 previewId 拦截不应触达服务端，实际新增命中 %d 次", confirmHits-hitsBefore)
		}

		// 5. 断开重连（ServiceShutdown -> drop -> ResetBridgePreviews）后，旧未消费 pidNew 绝不复活
		if err := bridge.ServiceShutdown(); err != nil {
			t.Fatalf("模拟断线失败: %v", err)
		}
		afterReconnect := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewId":"` + pidNew + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary","java-memory-cost"]}}`)
		if reply, err := bridge.Call(afterReconnect); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("断开重连后断线前签发的 previewId 应被 Bridge 拒绝，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != hitsBefore {
			t.Fatalf("断线后失效 previewId 不应触达服务端，实际新增命中 %d 次", confirmHits-hitsBefore)
		}
	})
}

func TestTakeoverBridgeConfirm(t *testing.T) {
	t.Run("交接预览与逐项确认阻断未停写伪成功重复额外及重放断线不复活", func(t *testing.T) {
		fp := strings.Repeat("b", 64)
		scenario := "normal"
		var confirmHits int
		var previewSeq int
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			params, _ := req["params"].(map[string]any)
			action, _ := req["action"].(string)
			proj := map[string]any{"projectId": params["projectId"], "rootBindingId": params["rootBindingId"]}
			if action == actionTakeoverPreview {
				previewSeq++
				pid := fmt.Sprintf("tkp-bridge-%d", previewSeq)
				base := map[string]any{
					"project": proj, "operation": params["operation"], "previewId": pid, "previewFingerprint": fp,
					"confirmable": true, "previewOnly": false, "isolatedDrill": true, "realExecutionEnabled": false, "mutations": 0,
					"stopWriteVerified": true, "singleOwnerVerified": true, "dualResumeDetected": false, "prestateSnapshotVerified": true,
					"reasonCode": "preview-ready", "blockReasons": []any{},
					"steps":         []any{"verify-previous-stop-write", "snapshot-prestate", "handover-cli", "handover-login-resume", "enable-baton-owner"},
					"rollbackOrder": []any{"revoke-baton-owner", "restore-previous-login-resume", "restore-previous-cli", "verify-single-owner-restored"},
					"requiredChecks": []any{
						map[string]any{"id": "previous-stop-write-verified", "label": "旧方停写已核验"},
						map[string]any{"id": "single-owner-exclusive", "label": "保持单管理权"},
						map[string]any{"id": "reverse-rollback-ready", "label": "可逆序回退"},
						map[string]any{"id": "isolated-drill-only", "label": "仅隔离演练"},
					},
					"missingSources": []any{"managementSource"},
				}
				if scenario == "missing-stop-write-confirmable" {
					base["stopWriteVerified"] = false
				} else if scenario == "dual-resume-confirmable" {
					base["dualResumeDetected"] = true
				}
				return map[string]any{"version": 1, "requestId": req["requestId"], "ok": true, "data": base}
			}
			confirmHits++
			preserved := scenario != "desired-not-preserved"
			return map[string]any{
				"version": 1, "requestId": req["requestId"], "ok": true,
				"data": map[string]any{
					"project": proj, "operation": params["operation"],
					"previewId": params["previewId"], "previewFingerprint": params["previewFingerprint"],
					"outcome": "drill-validated", "isolatedDrill": true, "realExecutionEnabled": false,
					"realEffectApplied": false, "mutations": 0, "desiredStatePreserved": preserved,
					"singleOwnerInvariantHeld": true, "dualResumeDetected": false,
					"reasonCode": "isolated-drill-only", "notice": "交接隔离演练通过。",
				},
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		callPrev := func() string {
			t.Helper()
			req := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.preview","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover"}}`)
			raw, err := bridge.Call(req)
			if err != nil {
				t.Fatalf("正常交接预览失败: %v", err)
			}
			var dec struct {
				OK   bool `json:"ok"`
				Data struct {
					PreviewID string `json:"previewId"`
				} `json:"data"`
			}
			if err := json.Unmarshal(raw, &dec); err != nil || !dec.OK || dec.Data.PreviewID == "" {
				t.Fatalf("解析交接 previewId 失败: %s", raw)
			}
			return dec.Data.PreviewID
		}

		// 1. 未停写或双恢复却宣称 confirmable:true 的预览必须在 Bridge 层拦截
		for _, bad := range []string{"missing-stop-write-confirmable", "dual-resume-confirmable"} {
			scenario = bad
			req := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.preview","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover"}}`)
			if reply, err := bridge.Call(req); !errors.Is(err, errServiceUnavailable) || reply != nil {
				t.Fatalf("异常交接预览 %s 应被 Bridge 拦截，实际 reply=%q err=%v", bad, reply, err)
			}
		}

		// 2. 空数组、重复项、额外项与未知决策全部在 Bridge 层阻断，零触达服务端
		scenario = "normal"
		pidDup := callPrev()
		dupReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + pidDup + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["previous-stop-write-verified","previous-stop-write-verified","reverse-rollback-ready","isolated-drill-only"]}}`)
		if reply, err := bridge.Call(dupReq); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("重复勾选项应在 Bridge 层拒为 errBridgeRejected，实际 reply=%q err=%v", reply, err)
		}

		pidExtra := callPrev()
		extraReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + pidExtra + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["previous-stop-write-verified","single-owner-exclusive","reverse-rollback-ready","isolated-drill-only","extra-item"]}}`)
		if reply, err := bridge.Call(extraReq); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("额外勾选项应在 Bridge 层拒为 errBridgeRejected，实际 reply=%q err=%v", reply, err)
		}

		pidUnknown := callPrev()
		unkReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + pidUnknown + `","previewFingerprint":"` + fp + `","decision":"force","acknowledgedChecks":["previous-stop-write-verified","single-owner-exclusive","reverse-rollback-ready","isolated-drill-only"]}}`)
		if reply, err := bridge.Call(unkReq); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("未知决策应在 Bridge 层拒为 errBridgeRejected，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != 0 {
			t.Fatalf("非法交接确认不应触达服务端，实际命中 %d 次", confirmHits)
		}

		// 3. desiredStatePreserved:false 伪成功回包被 Bridge 拦截
		pidFalse := callPrev()
		scenario = "desired-not-preserved"
		falseReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + pidFalse + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["previous-stop-write-verified","single-owner-exclusive","reverse-rollback-ready","isolated-drill-only"]}}`)
		if reply, err := bridge.Call(falseReq); !errors.Is(err, errServiceUnavailable) || reply != nil {
			t.Fatalf("desiredStatePreserved:false 交接伪成功应被拦截，实际 reply=%q err=%v", reply, err)
		}

		// 4. 正常逐项确认通过一次后，重放、重复预览旧 ID 与断线重连后旧未消费 ID 均不可复活
		scenario = "normal"
		pidOK := callPrev()
		okReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + pidOK + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["previous-stop-write-verified","single-owner-exclusive","reverse-rollback-ready","isolated-drill-only"]}}`)
		if _, err := bridge.Call(okReq); err != nil {
			t.Fatalf("合法交接逐项确认应通过: %v", err)
		}
		if reply, err := bridge.Call(okReq); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("重放已消费交接确认应被拦截，实际 reply=%q err=%v", reply, err)
		}

		pidOld := callPrev()
		pidNew := callPrev()
		staleOldReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + pidOld + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["previous-stop-write-verified","single-owner-exclusive","reverse-rollback-ready","isolated-drill-only"]}}`)
		if reply, err := bridge.Call(staleOldReq); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("被重复预览覆盖的旧交接 previewId 应被拦截，实际 reply=%q err=%v", reply, err)
		}

		if err := bridge.ServiceShutdown(); err != nil {
			t.Fatalf("模拟断线失败: %v", err)
		}
		afterDrop := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + pidNew + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["previous-stop-write-verified","single-owner-exclusive","reverse-rollback-ready","isolated-drill-only"]}}`)
		if reply, err := bridge.Call(afterDrop); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("断线重连后断线前的交接 previewId 应被拒绝，实际 reply=%q err=%v", reply, err)
		}
	})

	t.Run("D3返工：Bridge拒绝非标准步骤与任意伪造必选核对列表", func(t *testing.T) {
		fp := strings.Repeat("c", 64)
		scenario := "fake-checks"
		var seq int
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			params, _ := req["params"].(map[string]any)
			proj := map[string]any{"projectId": params["projectId"], "rootBindingId": params["rootBindingId"]}
			seq++
			pid := fmt.Sprintf("tkp-d3-%d", seq)
			checks := []any{
				map[string]any{"id": "previous-stop-write-verified", "label": "旧方停写"},
				map[string]any{"id": "single-owner-exclusive", "label": "单权"},
				map[string]any{"id": "reverse-rollback-ready", "label": "回退"},
				map[string]any{"id": "isolated-drill-only", "label": "隔离"},
			}
			steps := []any{"verify-previous-stop-write", "snapshot-prestate", "handover-cli", "handover-login-resume", "enable-baton-owner"}
			confirmable := true
			previewOnly := false
			stopWriteOK := true
			reasonCode := "preview-ready"
			blockReasons := []any{}
			if scenario == "fake-checks" {
				checks = []any{map[string]any{"id": "arbitrary-fake-check", "label": "任意伪造项"}}
			} else if scenario == "fake-steps" {
				steps = []any{"arbitrary-fake-step"}
			} else if scenario == "blocked-preview" {
				confirmable = false
				previewOnly = true
				stopWriteOK = false
				reasonCode = "missing-stop-write-proof"
				blockReasons = []any{"missing-stop-write-proof"}
				checks = []any{}
			}
			return map[string]any{
				"version": 1, "requestId": req["requestId"], "ok": true,
				"data": map[string]any{
					"project": proj, "operation": params["operation"], "previewId": pid, "previewFingerprint": fp,
					"confirmable": confirmable, "previewOnly": previewOnly, "isolatedDrill": true, "realExecutionEnabled": false, "mutations": 0,
					"stopWriteVerified": stopWriteOK, "singleOwnerVerified": true, "dualResumeDetected": false, "prestateSnapshotVerified": true,
					"reasonCode": reasonCode, "blockReasons": blockReasons,
					"steps":          steps,
					"rollbackOrder":  []any{"revoke-baton-owner", "restore-previous-login-resume", "restore-previous-cli", "verify-single-owner-restored"},
					"requiredChecks": checks,
					"missingSources": []any{"managementSource"},
				},
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		for _, bad := range []string{"fake-checks", "fake-steps"} {
			scenario = bad
			req := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.preview","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover"}}`)
			if reply, err := bridge.Call(req); !errors.Is(err, errServiceUnavailable) || reply != nil {
				t.Fatalf("非标准交接预览 %s 应在 Bridge 层拒绝，实际 reply=%q err=%v", bad, reply, err)
			}
		}

		// 可确认预览后紧跟一次被阻断的新预览，Bridge 必须立即淘汰旧 previewId，防止旧批准复活
		scenario = "valid"
		reqValid := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.preview","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover"}}`)
		rawValid, err := bridge.Call(reqValid)
		if err != nil {
			t.Fatalf("有效交接预览失败: %v", err)
		}
		var dec struct {
			Data struct {
				PreviewID string `json:"previewId"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rawValid, &dec); err != nil || dec.Data.PreviewID == "" {
			t.Fatalf("解析有效 previewId 失败: %s", rawValid)
		}
		scenario = "blocked-preview"
		reqBlocked := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.preview","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover"}}`)
		if _, err := bridge.Call(reqBlocked); err != nil {
			t.Fatalf("阻断交接预览应正常回传: %v", err)
		}
		staleConfirm := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.takeover.confirm","params":{"projectId":"proj-tk","rootBindingId":"root-tk","operation":"apply-takeover","previewId":"` + dec.Data.PreviewID + `","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["previous-stop-write-verified","single-owner-exclusive","reverse-rollback-ready","isolated-drill-only"]}}`)
		if reply, err := bridge.Call(staleConfirm); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("被阻断新预览淘汰后的旧 previewId 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
	})
}
