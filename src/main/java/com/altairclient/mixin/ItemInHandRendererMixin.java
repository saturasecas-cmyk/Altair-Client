package com.altairclient.mixin;

import com.altairclient.modules.mods.NoAnimation;
import com.altairclient.modules.textures.PvpTextures;

import com.mojang.blaze3d.vertex.PoseStack;

import net.minecraft.client.renderer.FirstPersonHandsAndItemsRenderer;
import net.minecraft.client.renderer.state.level.FirstPersonHandsAndItemsRenderState;
import net.minecraft.client.renderer.state.level.PlayerRenderState;
import net.minecraft.world.InteractionHand;
import net.minecraft.client.renderer.SubmitNodeCollector;
import net.minecraft.world.entity.HumanoidArm;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.item.ItemDisplayContext;
import net.minecraft.world.item.ItemStack;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Short Swords / Low Shield (escala del objeto en la mano) y No Animation (sin balanceo del brazo). */
@Mixin(FirstPersonHandsAndItemsRenderer.class)
public abstract class ItemInHandRendererMixin {

    /** Escala del objeto en primera persona (aproximado: afecta al brazo con el objeto). */
    @Inject(method = "submitArmWithItem", at = @At("HEAD"), require = 0)
    private void altair$heldItem(PlayerRenderState playerState, FirstPersonHandsAndItemsRenderState handsState,
                                 float a, float b, InteractionHand hand, float c, ItemStack stack, float d,
                                 PoseStack poseStack, SubmitNodeCollector collector, int light, CallbackInfo ci) {
        if (stack != null && !stack.isEmpty()) {
            PvpTextures.transformHeldItem(stack, hand == InteractionHand.OFF_HAND, poseStack);
        }
    }

    @Inject(method = "applyItemArmAttackTransform", at = @At("HEAD"), cancellable = true, require = 0)
    private void altair$noAttackSwing(PoseStack poseStack, HumanoidArm arm, float swing, CallbackInfo ci) {
        if (NoAnimation.isEnabled()) {
            ci.cancel();
        }
    }

    @Inject(method = "swingArmWithItem", at = @At("HEAD"), cancellable = true, require = 0)
    private void altair$noArmSwing(float swing, PoseStack poseStack, int sign, HumanoidArm arm, CallbackInfo ci) {
        if (NoAnimation.isEnabled()) {
            ci.cancel();
        }
    }
}
